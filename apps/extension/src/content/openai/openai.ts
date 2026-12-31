import { CommuteEvent, ConnectWindowEnum, TabSession } from 'interfaces';
import { log, sleep } from '../../common/utils';
import { setOccupied } from '../../common/dom';
import { ContentAppAbstract } from '../content.abstract';
import { Host, StartPayload } from '../../common/interface';
import { DEFAULT_SELECTORS } from '../../common/selectors';
import {
    computeSignatureSync,
    countNonWhitespace,
    PromptTextSignature,
} from '../../common/workers/prompt-stream-worker';
import {
    appendLinesFragment,
    clearEditableElement,
    dispatchEnterKey,
    dispatchInputEvent,
    hasBrowserLayout,
    isElementDisplayed,
    isInsideHiddenPane,
    pasteTextViaClipboard,
    readInputText,
    resolveEditableInput,
    sameNormalizedText,
    yieldFrame,
} from '../shared/dom-input';
import { decodeResponseElement, stripIgnoredElements } from '../shared/response-decoder';
import { extractStableStreamingMarkdown } from '../shared/stream-prefix';
import {
    buildCompactReloadPrompt,
    buildCurrentTaskUpdatePrompt,
    buildDomCompactSummary,
    buildProjectInfoCompactionPrompt,
    ContextLimitDetectionResult,
    ContextRotationConfig,
    DEFAULT_CONTEXT_ROTATION_CONFIG,
    detectChatGPTContextLimit,
    detectChatGPTGeneralError,
    extractChatGPTDomTurns,
    formatSummaryHistoryForReload,
    getContextRotationConfig,
    getSummaryHistory,
    getSummarySlots,
    resolveEffectiveHistoryScope,
    splitSummarySlots,
    subscribeContextRotationConfig,
    truncateToCharBudget,
    upsertSummarySlot,
} from '../../common/context-rotation';

interface PendingCompactReloadPayload {
    compactSummary: string;
    systemPrompt?: string;
    switchId?: string;
    oldTabId?: number;
}

interface ReloadContextResult {
    compactSummary: string;
    systemPrompt?: string;
}

export class OpenAIContentApp extends ContentAppAbstract {
    readonly host = Host.ChatGPT;

    private rotationConfig: ContextRotationConfig = { ...DEFAULT_CONTEXT_ROTATION_CONFIG };
    private unsubscribeRotationConfig?: () => void;
    private popupObserver?: MutationObserver;
    private popupDebounceTimer?: ReturnType<typeof setTimeout>;
    private isRotating = false;
    private resumeHandled = false;
    private switchedAwayForCurrentTask = false;

    private totalTurnsInThread = 0;
    private turnsSinceLastSummary = 0;
    private rotationCount = 0;
    private lastRotatedAt = '';
    private sessionBaselineDomTurns = 0;

    constructor() {
        super();
        this.selectors = { ...DEFAULT_SELECTORS[Host.ChatGPT] };
    }

    init() {
        super.init();
        void getContextRotationConfig(this.host).then((cfg) => {
            this.rotationConfig = cfg;
        });
        this.unsubscribeRotationConfig?.();
        this.unsubscribeRotationConfig = subscribeContextRotationConfig((cfg) => {
            this.rotationConfig = cfg;
        }, this.host);
    }

    protected override onDisconnected(): void {
        if (this.popupDebounceTimer) {
            clearTimeout(this.popupDebounceTimer);
            this.popupDebounceTimer = undefined;
        }
        this.popupObserver?.disconnect();
        this.popupObserver = undefined;
        this.isRotating = false;
        this.resumeHandled = false;
        this.switchedAwayForCurrentTask = false;
        this.sessionBaselineDomTurns = 0;
        this.totalTurnsInThread = 0;
        this.turnsSinceLastSummary = 0;
        this.rotationCount = 0;
        this.lastRotatedAt = '';
    }

    protected setupUI() {
        super.setupUI();
        if (this.isSessionConnected()) {
            this.startPopupWatcher();
        }
    }

    protected onTabSessionReady(session: TabSession): void {
        if (this.isSessionConnected()) {
            this.startPopupWatcher();
        }
        if (!this.resumeHandled) {
            this.resumeHandled = true;
            void this.resumePendingCompactReload(session);
        }
    }

    protected async allowToStart(): Promise<boolean> {
        if (this.isRotating) {
            return false;
        }
        return super.allowToStart();
    }

    getLastResponse() {
        const key = this.outputFormat === 'image' ? 'agentBlockImage' : 'response';
        const responseEls = this.queryAll(key);
        return responseEls[responseEls.length - 1];
    }

    removeIgnoredClasses(rootEl: Element): Element {
        return stripIgnoredElements(rootEl, this.getSelector('ignoreClasses'));
    }

    async extractResponseText(): Promise<{ text: string; citations: any[] }> {
        return decodeResponseElement(
            this.getLastResponse(),
            this.outputFormat,
            this.getSelector('ignoreClasses'),
            false,
            { host: this.host, profile: 'claude-code' }
        );
    }

    private findTurnCompletionMarker(responseEl: Element, lastNodeSelector: string): Element | null {
        const allResponses = this.getAssistantTurnElements();
        let node: Element | null = responseEl;

        while (node && node !== document.body && node !== document.documentElement) {
            // Stop as soon as we step up into a shared container holding multiple assistant turns
            // so a previous completed turn's action bar never falsely marks the current turn done.
            let containedResponses = 0;
            for (const resp of allResponses) {
                if (node.contains(resp)) {
                    containedResponses += 1;
                    if (containedResponses > 1) {
                        return null;
                    }
                }
            }

            try {
                const markers = Array.from(node.querySelectorAll(lastNodeSelector));
                const validMarker = markers.find(
                    (el) =>
                        !el.closest('[style*="display: none"]') &&
                        !el.closest('[data-transcript-key^="user-message"]') &&
                        !el.closest('[data-user-message-bubble="true"]') &&
                        !el.closest('[data-message-author-role="user"]')
                );
                if (validMarker) {
                    return validMarker;
                }
            } catch {
                return null;
            }

            node = node.parentElement;
        }

        return null;
    }

    isResponseComplete(): boolean {
        const composingState = this.queryFirst('composingState');
        if (composingState) {
            return false;
        }

        const lastResponse = this.getLastResponse();
        if (!lastResponse) {
            return false;
        }

        const turnRoot = lastResponse.closest(
            '[data-talvt-turn-state], [data-testid^="conversation-turn-"], article'
        );
        if (
            turnRoot?.hasAttribute('data-talvt-turn-state') &&
            turnRoot.getAttribute('data-talvt-turn-state') !== 'complete'
        ) {
            return false;
        }

        const isAssistantMarker = (el: Element): boolean =>
            !el.closest(
                '[data-transcript-key^="user-message"], [data-user-message-bubble], [data-message-author-role="user"]'
            );

        const searchRoots: Element[] = [lastResponse];
        const legacyParent = lastResponse.parentElement?.parentElement;
        if (
            legacyParent &&
            legacyParent !== document.body &&
            legacyParent.tagName !== 'MAIN' &&
            !searchRoots.includes(legacyParent)
        ) {
            searchRoots.push(legacyParent);
        }
        if (turnRoot && !searchRoots.includes(turnRoot)) {
            searchRoots.push(turnRoot);
        }

        const lastNodeSelector = this.getSelector('lastNode');
        if (lastNodeSelector) {
            for (const root of searchRoots) {
                try {
                    const matches = Array.from(root.querySelectorAll(lastNodeSelector));
                    if (matches.some(isAssistantMarker)) {
                        return true;
                    }
                } catch {
                    // ignore invalid selector
                }
            }
        }

        if (turnRoot?.getAttribute('data-talvt-turn-state') === 'complete') {
            return Array.from(turnRoot.querySelectorAll('.turn-action-controls')).some(
                isAssistantMarker
            );
        }

        if (lastNodeSelector) {
            return Boolean(this.findTurnCompletionMarker(lastResponse, lastNodeSelector));
        }

        return false;
    }

    async setMode(_mode: any): Promise<void> {
        // ChatGPT mode switching not used yet.
    }

    private checkContextLimit(): ContextLimitDetectionResult {
        const inputEl = this.queryFirst('inputP') || this.queryFirst('input');
        const sendBtn = this.queryFirst('composingBtn');
        return detectChatGPTContextLimit(
            document,
            this.getSelectorList('contextLimitBanner'),
            inputEl,
            sendBtn
        );
    }

    protected override queryFirst(keyOrSelectors: string | readonly string[]): Element | null {
        const list =
            typeof keyOrSelectors === 'string'
                ? this.getSelectorList(keyOrSelectors)
                : keyOrSelectors;

        for (const selector of list) {
            if (!selector) continue;
            try {
                const matches = Array.from(document.querySelectorAll(selector));
                const visible = matches.find((el) => !isInsideHiddenPane(el));
                if (visible) return visible;
                if (matches[0] && !matches[0].closest('[style*="display: none"]')) {
                    return matches[0];
                }
            } catch {
                // ignore invalid selector
            }
        }
        return null;
    }

    protected override queryAll(key: string): Element[] {
        const selector = this.getSelector(key);
        if (!selector) return [];
        try {
            const all = Array.from(document.querySelectorAll(selector));
            return all.filter((el) => !el.closest('[style*="display: none"]'));
        } catch {
            return [];
        }
    }

    private getAssistantTurnElements(): Element[] {
        const seen = new Set<Element>();
        const combined: Element[] = [];
        for (const el of this.queryAll('response')) {
            if (!seen.has(el)) {
                seen.add(el);
                combined.push(el);
            }
        }
        try {
            document
                .querySelectorAll('[data-chatgpt-assistant-response], [data-message-author-role="assistant"]')
                .forEach((el) => {
                    if (!seen.has(el) && !el.closest('[style*="display: none"]')) {
                        seen.add(el);
                        combined.push(el);
                    }
                });
        } catch {
            // ignore selector errors
        }
        return combined;
    }

    private async sameSignature(actualText: string, expected: PromptTextSignature): Promise<boolean> {
        const sig =
            actualText.length <= 16_384
                ? computeSignatureSync(actualText)
                : await this.promptStreamWorker.computeSignature(actualText);
        return sig.nonWsLength === expected.nonWsLength && sig.hash === expected.hash;
    }

    private extractTailAnchor(text: string, maxChars = 48): string {
        let out = '';
        for (let i = text.length - 1; i >= 0 && out.length < maxChars; i--) {
            const ch = text[i];
            if (/[\p{L}\p{N}]/u.test(ch)) {
                out = ch + out;
            }
        }
        return out.toLowerCase();
    }

    private async matchesInsertedText(
        actualText: string,
        expectedSig: PromptTextSignature,
        expectedText?: string
    ): Promise<boolean> {
        if (!actualText) return expectedSig.nonWsLength === 0;
        if (expectedSig.nonWsLength === 0) return countNonWhitespace(actualText) === 0;

        const actualNonWs = countNonWhitespace(actualText);
        if (actualNonWs === expectedSig.nonWsLength && (await this.sameSignature(actualText, expectedSig))) {
            return true;
        }

        // Fail fast before touching the Web Worker if length is wildly off
        if (
            actualNonWs < Math.floor(expectedSig.nonWsLength * 0.85) ||
            actualNonWs > Math.ceil(expectedSig.nonWsLength * 1.05)
        ) {
            return false;
        }

        // Accept rich-editor normalization (e.g., ProseMirror converting markdown syntax or smart quotes)
        // only when the alphanumeric tail matches so dropped trailing chunks still fall back.
        if (expectedText) {
            const expectedTail = this.extractTailAnchor(expectedText);
            if (expectedTail.length >= 6) {
                const actualTail = this.extractTailAnchor(actualText);
                return actualTail.endsWith(expectedTail) || expectedTail.endsWith(actualTail);
            }
        }

        return this.sameSignature(actualText, expectedSig);
    }

    private formatParsingProgress(index: number, total: number): string {
        const pct = Math.min(99, Math.floor(((index + 1) / total) * 100));
        return `PARSING INPUT ${pct}%`;
    }

    private async streamChunksIntoEditor(
        editorEl: HTMLElement,
        chunks: string[],
        insertChunk: (chunk: string, index: number) => boolean,
        checkFirstChunk = true
    ): Promise<boolean> {
        if (chunks.length === 0) return false;
        try {
            for (let i = 0; i < chunks.length; i++) {
                this.extendTaskTimeout(120_000);
                if (chunks.length > 2) {
                    setOccupied(true, this.formatParsingProgress(i, chunks.length));
                }
                editorEl.focus();
                const ok = insertChunk(chunks[i], i);
                if (checkFirstChunk && i === 0 && !(ok && readInputText(editorEl).trim().length > 0)) {
                    return false;
                }
                if (i + 1 < chunks.length) {
                    await yieldFrame();
                }
            }
            return true;
        } catch {
            return false;
        }
    }

    private insertShortText(editorEl: HTMLElement, text: string): void {
        if (typeof document.execCommand === 'function') {
            try {
                clearEditableElement(editorEl);
                if (document.execCommand('insertText', false, text) && sameNormalizedText(readInputText(editorEl), text)) {
                    return;
                }
            } catch {
                // fallback to clipboard paste
            }
        }

        try {
            editorEl.textContent = '';
            if (pasteTextViaClipboard(editorEl, text) && sameNormalizedText(readInputText(editorEl), text)) {
                return;
            }
        } catch {
            // fallback to direct DOM assignment
        }

        editorEl.textContent = '';
        if (hasBrowserLayout() && text.includes('\n')) {
            appendLinesFragment(editorEl, text);
        } else {
            editorEl.textContent = text;
        }
        dispatchInputEvent(editorEl, text);
    }

    private async clearAndSetInputText(
        inputEl: HTMLElement,
        text: string,
        precomputed?: { chunks?: string[]; signature?: PromptTextSignature }
    ): Promise<void> {
        const editorEl = resolveEditableInput(inputEl) || inputEl;
        editorEl.focus();

        if (editorEl instanceof HTMLTextAreaElement || editorEl instanceof HTMLInputElement) {
            editorEl.value = text;
            editorEl.dispatchEvent(new Event('input', { bubbles: true }));
            editorEl.dispatchEvent(new Event('change', { bubbles: true }));
            return;
        }

        const STREAM_SLICE_THRESHOLD = 2_500;
        if (text.length <= STREAM_SLICE_THRESHOLD) {
            this.insertShortText(editorEl, text);
            return;
        }

        // Large payload path: prepare chunks & signature in Web Worker, then stream into DOM across frames
        const { chunks, signature: expectedSig } =
            precomputed?.chunks?.length && precomputed?.signature
                ? { chunks: precomputed.chunks, signature: precomputed.signature }
                : await this.promptStreamWorker.prepareChunks(text, STREAM_SLICE_THRESHOLD);

        clearEditableElement(editorEl);

        const verify = async (): Promise<boolean> => {
            if (chunks.length > 2) setOccupied(true, 'VERIFYING INPUT...');
            return this.matchesInsertedText(readInputText(editorEl), expectedSig, text);
        };

        // Strategy 1: Streaming execCommand('insertText') chunk-by-chunk with frame yields
        if (
            typeof document.execCommand === 'function' &&
            (await this.streamChunksIntoEditor(editorEl, chunks, (chunk) =>
                document.execCommand('insertText', false, chunk)
            )) &&
            (await verify())
        ) {
            return;
        }

        // Strategy 2: Streaming chunked paste via ClipboardEvent
        if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
            editorEl.textContent = '';
            const pasted = await this.streamChunksIntoEditor(editorEl, chunks, (chunk) =>
                pasteTextViaClipboard(editorEl, chunk)
            );
            if (pasted && (await verify())) {
                return;
            }
        }

        // Strategy 3: Time-sliced DocumentFragment <p> batch insertion with single final input dispatch
        const hasLayout = hasBrowserLayout();
        editorEl.textContent = '';
        await this.streamChunksIntoEditor(
            editorEl,
            chunks,
            (chunk) => {
                if (hasLayout && chunk.includes('\n')) {
                    appendLinesFragment(editorEl, chunk);
                } else {
                    editorEl.appendChild(document.createTextNode(chunk));
                }
                return true;
            },
            false
        );

        if (chunks.length > 2) setOccupied(true, 'VERIFYING INPUT...');
        dispatchInputEvent(editorEl, text.slice(0, 512));
    }

    private findEnabledSendButton(scopeRoot?: Element | null): HTMLButtonElement | null {
        const root: ParentNode = scopeRoot || document;
        for (const sel of this.getSelectorList('composingBtn')) {
            if (!sel) continue;
            try {
                const matches = Array.from(root.querySelectorAll<HTMLButtonElement>(sel)).filter(
                    (btn) => !btn.closest('[style*="display: none"]')
                );
                const enabledVisible = matches.find(
                    (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true' && isElementDisplayed(btn)
                );
                if (enabledVisible) return enabledVisible;
                const enabledAny = matches.find(
                    (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true'
                );
                if (enabledAny) return enabledAny;
            } catch {
                // ignore invalid selector
            }
        }
        return null;
    }

    private async submitPromptText(
        text: string,
        precomputed?: { chunks?: string[]; signature?: PromptTextSignature }
    ): Promise<boolean> {
        const inputEl = resolveEditableInput(
            (this.queryFirst('input') || this.queryFirst('inputP')) as HTMLElement | null
        );
        if (!inputEl) {
            return false;
        }

        const limit = this.checkContextLimit();
        if (limit.isComposerLocked) {
            return false;
        }

        const initialAssistantCount = this.getAssistantTurnElements().length;
        const initialUserCount = this.queryAll('userMessage').length;
        const expectedSig =
            precomputed?.signature ||
            (text.length <= 16_384
                ? computeSignatureSync(text)
                : await this.promptStreamWorker.computeSignature(text));

        const hasSubmittedSignal = () => {
            const currentInput = resolveEditableInput(
                (this.queryFirst('input') || this.queryFirst('inputP')) as HTMLElement | null
            );
            const inputCleared = Boolean(currentInput && readInputText(currentInput).trim().length === 0);
            const streaming = Boolean(this.queryFirst('composingState'));
            const newAssistant = this.getAssistantTurnElements().length > initialAssistantCount;
            const newUser = this.queryAll('userMessage').length > initialUserCount;
            return inputCleared || streaming || newAssistant || newUser;
        };

        for (let submitAttempt = 0; submitAttempt < 3; submitAttempt++) {
            const rawInput = (this.queryFirst('input') || this.queryFirst('inputP')) as HTMLElement | null;
            const targetInput = resolveEditableInput(rawInput);
            if (!targetInput) return false;

            const currentText = readInputText(targetInput);
            const alreadyMatches =
                submitAttempt > 0 && (await this.matchesInsertedText(currentText, expectedSig, text));
            if (!alreadyMatches) {
                await this.clearAndSetInputText(targetInput, text, precomputed);
            } else {
                targetInput.focus();
                targetInput.dispatchEvent(new Event('input', { bubbles: true }));
            }

            setOccupied(true, 'SUBMITTING...');

            // Wait for React/ProseMirror composer to enable the Send button within the same form
            const composerForm = targetInput.closest('form');
            let submitBtn: HTMLButtonElement | null = null;
            const btnDeadline = Date.now() + 2500;
            while (Date.now() < btnDeadline) {
                submitBtn =
                    this.findEnabledSendButton(composerForm) || this.findEnabledSendButton();
                if (submitBtn) break;
                await sleep(100);
            }

            if (submitBtn) {
                submitBtn.click();
            } else {
                dispatchEnterKey(targetInput, true);
            }

            // Verify submission actually cleared the composer or started a turn
            const verifyDeadline = Date.now() + 2500;
            while (Date.now() < verifyDeadline) {
                if (hasSubmittedSignal()) {
                    return true;
                }
                await sleep(120);
            }

            // Re-try Enter only if text is still sitting in the composer
            const stillInBox = readInputText(targetInput).trim().length > 0;
            if (!stillInBox) {
                return true;
            }

            if (submitBtn) {
                dispatchEnterKey(targetInput);
                await sleep(300);
                if (hasSubmittedSignal()) {
                    return true;
                }
            }
        }

        // Clear only when confirmed by DOM signal after a submit attempt
        return false;
    }

    private waitForNextAssistantResponse(
        previousResponseCount: number,
        timeoutMs: number
    ): Promise<{ text: string; hitLimit: boolean; popupNewChatButton?: HTMLElement | null }> {
        const previousLastResponseEl = this.getLastResponse() || null;
        return new Promise((resolve) => {
            let settled = false;
            let sawStreaming = false;
            let settlingComplete = false;
            let observer: MutationObserver | undefined;
            const timers: {
                poll?: ReturnType<typeof setInterval>;
                hard?: ReturnType<typeof setTimeout>;
            } = {};

            const finish = async (
                extract: boolean,
                hitLimit = false,
                popupNewChatButton?: HTMLElement | null
            ) => {
                if (settled) return;
                settled = true;
                observer?.disconnect();
                if (timers.poll) clearInterval(timers.poll);
                if (timers.hard) clearTimeout(timers.hard);

                if (!extract) {
                    resolve({ text: '', hitLimit, popupNewChatButton });
                    return;
                }
                const prevFormat = this.outputFormat;
                this.outputFormat = 'plain';
                try {
                    const data = await this.extractResponseText();
                    resolve({ text: (data.text || '').trim(), hitLimit: false });
                } catch {
                    resolve({ text: '', hitLimit: false });
                } finally {
                    this.outputFormat = prevFormat;
                }
            };

            const evaluate = () => {
                if (settled || settlingComplete) return;
                const limit = this.checkContextLimit();
                if (limit.limitReached && !this.queryFirst('composingState')) {
                    void finish(false, true, limit.popupNewChatButton);
                    return;
                }

                const composing = Boolean(this.queryFirst('composingState'));
                if (composing) {
                    sawStreaming = true;
                }

                const currentCount = this.queryAll('response').length;
                const currentLastEl = this.getLastResponse() || null;
                const hasNewTurn =
                    currentCount > previousResponseCount ||
                    (Boolean(currentLastEl) && currentLastEl !== previousLastResponseEl) ||
                    sawStreaming;
                if (hasNewTurn && this.isResponseComplete()) {
                    settlingComplete = true;
                    setTimeout(() => {
                        if (settled) return;
                        if (this.queryFirst('composingState') || !this.isResponseComplete()) {
                            settlingComplete = false;
                            return;
                        }
                        void finish(true);
                    }, 350);
                }
            };

            timers.hard = setTimeout(() => {
                void finish(false, false);
            }, timeoutMs);

            if (typeof MutationObserver !== 'undefined' && document.body) {
                observer = new MutationObserver(() => evaluate());
                observer.observe(document.body, {
                    childList: true,
                    subtree: true,
                    characterData: true,
                });
            }
            timers.poll = setInterval(() => evaluate(), 250);
            evaluate();
        });
    }

    private extractAiCompactText(
        raw: string,
        tag: 'project_info' | 'current_task' | 'session_compact' = 'session_compact',
        maxChars = this.rotationConfig.currentTaskMaxChars,
        noTruncate = this.rotationConfig.noTruncateHistory
    ): string {
        const trimmed = (raw || '').trim();
        if (!trimmed) return '';
        const primaryRegex = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i');
        const primaryMatch = trimmed.match(primaryRegex);
        const fallbackMatch =
            !primaryMatch && tag !== 'session_compact'
                ? trimmed.match(/<session_compact>([\s\S]*?)<\/session_compact>/i)
                : null;
        const extracted = (primaryMatch?.[1] ?? fallbackMatch?.[1] ?? trimmed).trim();
        return noTruncate ? extracted : truncateToCharBudget(extracted, maxChars);
    }

    /**
     * Emits an in-conversation summary prompt directly inside this ChatGPT chat,
     * waits for ChatGPT's reply, and upserts the target slot in chrome.storage.local:
     * - Initial batch (when project_info is empty): edits Project Information first.
     * - Subsequent batches: modifies Current Task in-place.
     */
    private async runAndStoreInChatSummary(
        source: 'auto_batch' | 'auto_5_turns' | 'manual' = 'auto_batch',
        targetSlot?: 'project_info' | 'current_task'
    ): Promise<{
        ok: boolean;
        slot?: 'project_info' | 'current_task';
        hitLimit?: boolean;
        popupNewChatButton?: HTMLElement | null;
        error?: string;
    }> {
        const limit = this.checkContextLimit();
        if (limit.limitReached) {
            return {
                ok: false,
                hitLimit: true,
                popupNewChatButton: limit.popupNewChatButton,
            };
        }

        const activeTabId = this.windowSession?.tabId;
        const activeWorkspaceId = this.boundWorkspaceId || this.windowSession?.workspaceId;
        const historyScope = await resolveEffectiveHistoryScope({
            tabId: activeTabId,
            workspaceId: activeWorkspaceId,
            defaultScope: this.rotationConfig.defaultHistoryScope,
        });
        const noTruncate = this.rotationConfig.noTruncateHistory;
        const slots = await getSummarySlots(activeWorkspaceId, activeTabId, historyScope);
        const slot: 'project_info' | 'current_task' =
            targetSlot ?? (!slots.projectInfo?.summary ? 'project_info' : 'current_task');
        const maxChars =
            slot === 'project_info'
                ? this.rotationConfig.projectInfoMaxChars
                : this.rotationConfig.currentTaskMaxChars;

        setOccupied(
            true,
            slot === 'project_info' ? 'SAVING PROJECT INFO...' : 'UPDATING TASK...'
        );
        const prevResponses = this.queryAll('response').length;
        const prompt =
            slot === 'project_info'
                ? buildProjectInfoCompactionPrompt(
                      maxChars,
                      targetSlot === 'project_info' ? slots.projectInfo?.summary : undefined,
                      { noTruncate }
                  )
                : buildCurrentTaskUpdatePrompt(
                      maxChars,
                      slots.currentTask?.summary,
                      this.rotationConfig.summaryIntervalTurns,
                      { noTruncate }
                  );
        const submitted = await this.submitPromptText(prompt);
        if (!submitted) {
            return { ok: false, slot, error: 'Failed to submit summary prompt' };
        }

        const result = await this.waitForNextAssistantResponse(
            prevResponses,
            this.rotationConfig.summaryTimeoutMs
        );
        if (result.hitLimit) {
            return {
                ok: false,
                slot,
                hitLimit: true,
                popupNewChatButton: result.popupNewChatButton,
            };
        }

        const summaryText = this.extractAiCompactText(result.text, slot, maxChars, noTruncate);
        if (!summaryText) {
            return { ok: false, slot, error: 'Empty summary response from ChatGPT' };
        }

        const turnEnd = Math.max(1, this.totalTurnsInThread);
        const span = Math.max(1, this.turnsSinceLastSummary || this.rotationConfig.summaryIntervalTurns);
        const turnStart = Math.max(1, turnEnd - span + 1);

        await upsertSummarySlot({
            slot,
            summary: summaryText,
            turnStart,
            turnEnd,
            maxChars,
            noTruncate,
            enabled: true,
            source,
            provider: this.host,
            workspaceId: activeWorkspaceId,
            tabId: activeTabId,
            scope: historyScope,
        });

        this.turnsSinceLastSummary = 0;
        return { ok: true, slot };
    }

    private extractDomTurnsFromPage() {
        const assistantDomSelectors = Array.from(
            new Set([
                ...this.getSelectorList('response').filter((s) => !s.includes(':nth-last-child')),
                '[data-message-author-role="assistant"]',
            ])
        );
        return extractChatGPTDomTurns(
            document,
            this.getSelectorList('userMessage'),
            assistantDomSelectors
        );
    }

    private isTaskAborted(taskUuid?: string): boolean {
        if (this.stopped) return true;
        const activeUuid = this.getCurrentMessageUuid();
        return Boolean(taskUuid && activeUuid && activeUuid !== taskUuid);
    }

    /**
     * Loads the bounded two-slot Summary History from extension storage first.
     * Falls back to backend/DOM transcript compact only when stored history is empty.
     */
    private async acquireReloadContext(): Promise<ReloadContextResult> {
        const noTruncate = this.rotationConfig.noTruncateHistory;
        const maxHistoryChars = this.rotationConfig.maxReloadHistoryChars;
        const maxSystemChars = this.rotationConfig.maxReloadSystemChars;
        const activeTabId = this.windowSession?.tabId;
        const activeWorkspaceId = this.boundWorkspaceId || this.windowSession?.workspaceId;
        const historyScope = await resolveEffectiveHistoryScope({
            tabId: activeTabId,
            workspaceId: activeWorkspaceId,
            defaultScope: this.rotationConfig.defaultHistoryScope,
        });
        let historyText = '';
        try {
            const entries = await getSummaryHistory(activeWorkspaceId, activeTabId, historyScope);
            historyText = formatSummaryHistoryForReload(entries, null, {
                maxTotalChars: maxHistoryChars,
                projectInfoMaxChars: this.rotationConfig.projectInfoMaxChars,
                currentTaskMaxChars: this.rotationConfig.currentTaskMaxChars,
                noTruncate,
            });
        } catch (err) {
            log('Failed to load summary history from storage:', err);
        }

        let domTurns: ReturnType<typeof extractChatGPTDomTurns> = [];
        if (!historyText || this.turnsSinceLastSummary > 0) {
            const allDomTurns = this.extractDomTurnsFromPage();
            if (allDomTurns.length < this.sessionBaselineDomTurns) {
                this.sessionBaselineDomTurns = 0;
            }
            domTurns =
                this.sessionBaselineDomTurns > 0
                    ? allDomTurns.slice(this.sessionBaselineDomTurns)
                    : allDomTurns;
        }

        let backendResult: {
            compactSummary?: string;
            systemPrompt?: string;
        } | null = null;

        try {
            backendResult = await this.sendWsRpc(
                CommuteEvent.ContextCompactRequest,
                CommuteEvent.ContextCompactResponse,
                {
                    domTurns,
                    targetChars: noTruncate ? 100_000 : maxHistoryChars,
                },
                15_000
            );
        } catch (err) {
            log('Backend ContextCompactRequest unavailable:', err);
        }

        const boundedSystemPrompt =
            backendResult?.systemPrompt && (noTruncate || maxSystemChars > 0)
                ? noTruncate
                    ? backendResult.systemPrompt
                    : truncateToCharBudget(backendResult.systemPrompt, maxSystemChars)
                : undefined;

        if (historyText) {
            let combinedSummary = historyText;
            const recentHeader = '[Unsummarized Recent Turns]';
            const remainingBudget = maxHistoryChars - historyText.length - recentHeader.length - 4;
            if (
                this.turnsSinceLastSummary > 0 &&
                domTurns.length > 0 &&
                (noTruncate || remainingBudget >= 200)
            ) {
                const recentTurnCount = Math.min(domTurns.length, this.turnsSinceLastSummary * 2);
                const recentDom = domTurns.slice(-recentTurnCount);
                const recentExcerpt = noTruncate
                    ? recentDom
                          .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.text}`)
                          .join('\n')
                    : buildDomCompactSummary(recentDom, Math.min(1000, remainingBudget));
                if (recentExcerpt) {
                    const combined = `${historyText}\n\n${recentHeader}\n${recentExcerpt}`;
                    combinedSummary = noTruncate
                        ? combined
                        : truncateToCharBudget(combined, maxHistoryChars);
                }
            }
            return {
                compactSummary: noTruncate
                    ? combinedSummary
                    : truncateToCharBudget(combinedSummary, maxHistoryChars),
                systemPrompt: boundedSystemPrompt,
            };
        }

        if (backendResult?.compactSummary) {
            return {
                compactSummary: noTruncate
                    ? backendResult.compactSummary
                    : truncateToCharBudget(backendResult.compactSummary, maxHistoryChars),
                systemPrompt: boundedSystemPrompt,
            };
        }

        const domSummary = buildDomCompactSummary(
            domTurns,
            noTruncate ? Math.max(maxHistoryChars, 20_000) : maxHistoryChars
        );
        return {
            compactSummary: noTruncate ? domSummary : truncateToCharBudget(domSummary, maxHistoryChars),
            systemPrompt: boundedSystemPrompt,
        };
    }

    private async waitForBlankNewChat(
        initialUrl: string,
        initialResponseCount: number,
        timeoutMs = 5000
    ): Promise<boolean> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const responses = this.queryAll('response');
            const users = this.queryAll('userMessage');
            const inputEl = this.queryFirst('inputP') || this.queryFirst('input');
            const limit = this.checkContextLimit();
            const urlChanged = window.location.href !== initialUrl;
            const threadCleared =
                (responses.length === 0 && users.length === 0) ||
                (urlChanged && responses.length < Math.max(1, initialResponseCount)) ||
                (urlChanged && !limit.limitReached && responses.length <= 1);

            if (threadCleared && inputEl && !limit.limitReached && !limit.isComposerLocked) {
                return true;
            }
            await sleep(200);
        }
        return false;
    }

    private async waitForInputReady(timeoutMs = 15_000): Promise<boolean> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const inputEl = this.queryFirst('inputP') || this.queryFirst('input');
            const limit = this.checkContextLimit();
            if (inputEl && !limit.isComposerLocked) {
                return true;
            }
            await sleep(250);
        }
        return false;
    }

    private findNewChatCandidate(popupNewChatButton?: HTMLElement | null): HTMLElement | null {
        if (popupNewChatButton && popupNewChatButton.isConnected) {
            return popupNewChatButton;
        }
        const matches: HTMLElement[] = [];
        for (const sel of this.getSelectorList('newChatButton')) {
            if (!sel) continue;
            try {
                document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
                    if (!matches.includes(el)) matches.push(el);
                });
            } catch {
                // ignore invalid selector
            }
        }
        const visible = matches.find((el) => isElementDisplayed(el));
        return visible || matches[0] || null;
    }

    private triggerNewChatKeyboardShortcut(): void {
        const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent || '');
        const ev = new KeyboardEvent('keydown', {
            key: 'O',
            code: 'KeyO',
            shiftKey: true,
            metaKey: isMac,
            ctrlKey: !isMac,
            bubbles: true,
            cancelable: true,
        });
        document.dispatchEvent(ev);
    }

    private async clickNewChatButton(popupNewChatButton?: HTMLElement | null): Promise<boolean> {
        const existingResponses = this.getAssistantTurnElements();
        const existingUsers = this.queryAll('userMessage');
        const inputReady = Boolean(this.queryFirst('inputP') || this.queryFirst('input'));
        const limit = this.checkContextLimit();
        if (
            existingResponses.length === 0 &&
            existingUsers.length === 0 &&
            inputReady &&
            !limit.limitReached &&
            !limit.isComposerLocked
        ) {
            this.sessionBaselineDomTurns = 0;
            return true;
        }

        const initialUrl = window.location.href;
        const initialResponseCount = Math.max(this.queryAll('response').length, existingResponses.length);

        const candidate = this.findNewChatCandidate(popupNewChatButton);
        if (candidate) {
            candidate.click();
            if (await this.waitForBlankNewChat(initialUrl, initialResponseCount, 3000)) {
                this.sessionBaselineDomTurns = 0;
                return true;
            }
        }

        // If popup button didn't clear the thread, try the visible sidebar/header New Chat button
        if (popupNewChatButton) {
            const fallbackNewChat = this.findNewChatCandidate(null);
            if (fallbackNewChat && fallbackNewChat !== popupNewChatButton) {
                fallbackNewChat.click();
                if (await this.waitForBlankNewChat(initialUrl, initialResponseCount, 2500)) {
                    return true;
                }
            }
        }

        // Try expanding sidebar only if an explicit open-sidebar button is visible
        const sidebarToggle = document.querySelector<HTMLElement>(
            '[data-testid="open-sidebar-button"], button[aria-label*="Open sidebar" i]'
        );
        if (sidebarToggle && isElementDisplayed(sidebarToggle)) {
            sidebarToggle.click();
            await sleep(300);
            const afterToggleCandidate = this.findNewChatCandidate();
            if (afterToggleCandidate) {
                afterToggleCandidate.click();
                if (await this.waitForBlankNewChat(initialUrl, initialResponseCount, 2500)) {
                    return true;
                }
            }
        }

        // Fallback to ChatGPT SPA shortcut (Cmd/Ctrl+Shift+O) without reloading the page
        this.triggerNewChatKeyboardShortcut();
        return this.waitForBlankNewChat(initialUrl, initialResponseCount, 2500);
    }

    private async seedCompactIntoNewChat(
        compactSummary: string,
        systemPrompt?: string
    ): Promise<boolean> {
        if (!compactSummary.trim() && !systemPrompt?.trim()) {
            return false;
        }
        const ready = await this.waitForInputReady(15_000);
        if (!ready) return false;

        const reloadPrompt = buildCompactReloadPrompt(compactSummary, systemPrompt, {
            maxSystemChars: this.rotationConfig.maxReloadSystemChars,
            maxHistoryChars: this.rotationConfig.maxReloadHistoryChars,
            noTruncate: this.rotationConfig.noTruncateHistory,
        });
        for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt > 0) {
                await sleep(800);
            }
            const prevResponses = this.getAssistantTurnElements().length;
            const submitted = await this.submitPromptText(reloadPrompt);
            if (!submitted) continue;

            const waitRes = await this.waitForNextAssistantResponse(prevResponses, 30_000);
            if (waitRes.text || waitRes.hitLimit) {
                return !waitRes.hitLimit;
            }
            // If DOM already shows our reload prompt was sent (e.g. user turn or assistant turn added), treat as seeded
            if (this.getAssistantTurnElements().length > prevResponses || this.queryAll('userMessage').length > 0) {
                return true;
            }
        }
        return false;
    }

    private async notifyContextReset(
        compactSummary: string,
        contextReloaded: boolean,
        switchId?: string
    ): Promise<void> {
        try {
            const res = await this.sendWsRpc<{ rotationCount?: number; lastRotatedAt?: string }>(
                CommuteEvent.ContextReset,
                CommuteEvent.ContextResetResponse,
                {
                    tabId: this.windowSession?.tabId,
                    url: window.location.href,
                    title: document.title,
                    compactSummary,
                    contextReloaded,
                    switchId,
                },
                10_000
            );
            this.rotationCount =
                typeof res.rotationCount === 'number'
                    ? res.rotationCount
                    : this.rotationCount + 1;
            this.lastRotatedAt = res.lastRotatedAt || new Date().toISOString();
        } catch (err) {
            log('Failed to notify backend ContextReset:', err);
            this.rotationCount += 1;
            this.lastRotatedAt = new Date().toISOString();
        }
        this.totalTurnsInThread = 0;
        this.turnsSinceLastSummary = 0;
    }

    private async resumePendingCompactReload(session: TabSession): Promise<void> {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;

        let pending: PendingCompactReloadPayload | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                pending = (await chrome.runtime.sendMessage({
                    source: ConnectWindowEnum.GetPendingCompactReload,
                    payload: { tabId: session.tabId },
                })) as PendingCompactReloadPayload | null;
            } catch {
                return;
            }
            if (pending) break;
            await sleep(250);
        }

        if (!pending) {
            if (this.totalTurnsInThread === 0 && this.sessionBaselineDomTurns === 0) {
                this.sessionBaselineDomTurns = this.extractDomTurnsFromPage().length;
            }
            return;
        }

        if (this.isRotating) return;
        this.isRotating = true;
        this.sessionBaselineDomTurns = 0;
        setOccupied(true, 'RELOADING HISTORY...');
        try {
            // Give a newly opened ChatGPT tab a brief window to finish React hydration
            await sleep(500);

            const reloaded = await this.seedCompactIntoNewChat(
                pending.compactSummary || '',
                pending.systemPrompt
            );

            try {
                await chrome.runtime.sendMessage({
                    source: ConnectWindowEnum.ClearPendingCompactReload,
                    payload: { tabId: session.tabId },
                });
            } catch {
                // ignore cleanup failure
            }

            await this.notifyContextReset(
                pending.compactSummary,
                reloaded,
                pending.switchId
            );
        } finally {
            setOccupied(false);
            this.isRotating = false;
        }
    }

    private async performSwitchAndReload(
        reason: string,
        options: {
            popupNewChatButton?: HTMLElement | null;
            forceNewChromeTab?: boolean;
        } = {}
    ): Promise<{ switchedToNewTab: boolean }> {
        if (!this.isSessionConnected()) {
            log(`Ignoring tab switch (${reason}) because tab is not connected`);
            return { switchedToNewTab: false };
        }
        if (this.isRotating) {
            return { switchedToNewTab: false };
        }

        this.isRotating = true;
        this.extendTaskTimeout(120_000);
        log(`Switching ChatGPT thread (${reason}), mode=${this.rotationConfig.switchMode}`);
        try {
            setOccupied(true, 'LOADING HISTORY...');
            const { compactSummary, systemPrompt } = await this.acquireReloadContext();

            const useNewChromeTab =
                options.forceNewChromeTab ||
                this.rotationConfig.switchMode === 'new_chrome_tab';

            if (useNewChromeTab && this.windowSession?.tabId && typeof chrome !== 'undefined') {
                setOccupied(true, 'SWITCHING TAB...');
                const switchId =
                    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                        ? crypto.randomUUID()
                        : `sw-${Date.now()}`;

                try {
                    await this.sendWsRpc(
                        CommuteEvent.TabSwitchPrepare,
                        CommuteEvent.TabSwitchPrepareResponse,
                        { switchId },
                        10_000
                    );

                    const res = (await chrome.runtime.sendMessage({
                        source: ConnectWindowEnum.SwitchToNewChatTab,
                        payload: {
                            tabId: this.windowSession.tabId,
                            compactSummary,
                            systemPrompt,
                            switchId,
                            closeOldTab: this.rotationConfig.closeOldTabOnSwitch,
                            targetUrl: 'https://chatgpt.com/',
                        },
                    })) as { ok?: boolean } | undefined;

                    if (res?.ok) {
                        return { switchedToNewTab: true };
                    }
                } catch (err) {
                    log('new_chrome_tab switch failed, falling back to in-tab New Chat:', err);
                }
            }

            setOccupied(true, 'OPENING NEW CHAT...');
            const clicked = await this.clickNewChatButton(options.popupNewChatButton);
            if (!clicked) {
                // Stay in current browser tab without reloading the page
                await this.notifyContextReset(compactSummary, false);
                return { switchedToNewTab: false };
            }

            setOccupied(true, 'RELOADING HISTORY...');
            const reloaded = await this.seedCompactIntoNewChat(compactSummary, systemPrompt);
            await this.notifyContextReset(compactSummary, reloaded);
            return { switchedToNewTab: false };
        } finally {
            this.isRotating = false;
        }
    }

    private startPopupWatcher() {
        if (!this.isSessionConnected()) return;
        if (typeof MutationObserver === 'undefined' || !document.body) return;
        if (this.popupObserver) return;

        this.popupObserver = new MutationObserver(() => {
            if (!this.isSessionConnected()) return;
            if (!this.rotationConfig.enabled || !this.rotationConfig.forceSwitchOnPopup) return;
            if (this.isTaskBusy() || this.isRotating) return;

            clearTimeout(this.popupDebounceTimer);
            this.popupDebounceTimer = setTimeout(() => {
                if (!this.isSessionConnected()) return;
                if (this.isTaskBusy() || this.isRotating) return;
                const limit = this.checkContextLimit();
                if (!limit.popupDetected) return;

                void (async () => {
                    await this.occupyTab('SWITCHING TAB...');
                    try {
                        await this.performSwitchAndReload('idle_popup_forced', {
                            popupNewChatButton: limit.popupNewChatButton,
                        });
                    } finally {
                        await this.releaseTab();
                    }
                })();
            }, 300);
        });

        this.popupObserver.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
        });
    }

    async getContextStatus(): Promise<Record<string, unknown>> {
        const activeTabId = this.windowSession?.tabId;
        const activeWorkspaceId = this.boundWorkspaceId || this.windowSession?.workspaceId;
        const historyScope = await resolveEffectiveHistoryScope({
            tabId: activeTabId,
            workspaceId: activeWorkspaceId,
            defaultScope: this.rotationConfig.defaultHistoryScope,
        });
        const entries = await getSummaryHistory(activeWorkspaceId, activeTabId, historyScope);
        const slots = splitSummarySlots(entries);
        return {
            supported: true,
            host: this.host,
            enabled: this.rotationConfig.enabled,
            switchMode: this.rotationConfig.switchMode,
            summaryIntervalTurns: this.rotationConfig.summaryIntervalTurns,
            turnsSinceLastSummary: this.turnsSinceLastSummary,
            totalTurnsInThread: this.totalTurnsInThread,
            historyCount: entries.filter((e) => e.enabled).length,
            hasProjectInfo: Boolean(slots.projectInfo?.summary),
            hasCurrentTask: Boolean(slots.currentTask?.summary),
            nextSummarySlot: slots.projectInfo?.summary ? 'current_task' : 'project_info',
            rotationCount: this.rotationCount,
            lastRotatedAt: this.lastRotatedAt || null,
            isRotating: this.isRotating,
        };
    }

    async triggerManualSummary(
        targetSlot?: 'project_info' | 'current_task'
    ): Promise<{ ok: boolean; slot?: 'project_info' | 'current_task'; error?: string }> {
        if (this.isTaskBusy() || this.isRotating) {
            return { ok: false, error: 'Tab is currently busy' };
        }
        await this.occupyTab('SUMMARIZING...');
        try {
            const res = await this.runAndStoreInChatSummary('manual', targetSlot);
            if (res.hitLimit) {
                await this.performSwitchAndReload('manual_summary_hit_limit', {
                    popupNewChatButton: res.popupNewChatButton,
                });
                return { ok: true, slot: res.slot };
            }
            return res.ok
                ? { ok: true, slot: res.slot }
                : { ok: false, slot: res.slot, error: res.error || 'Summary failed' };
        } finally {
            await this.releaseTab();
        }
    }

    async triggerManualContextRotate(): Promise<{ ok: boolean; error?: string }> {
        if (!this.isSessionConnected()) {
            return { ok: false, error: 'Tab is not connected' };
        }
        if (this.isTaskBusy() || this.isRotating) {
            return { ok: false, error: 'Tab is currently busy' };
        }
        await this.occupyTab('SWITCHING TAB...');
        try {
            const limit = this.checkContextLimit();
            await this.performSwitchAndReload('manual_trigger', {
                popupNewChatButton: limit.popupNewChatButton,
            });
            return { ok: true };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        } finally {
            await this.releaseTab();
        }
    }

    protected async onAfterTaskComplete(_completedTask: StartPayload): Promise<void> {
        if (this.switchedAwayForCurrentTask) {
            this.switchedAwayForCurrentTask = false;
            return;
        }

        if (!this.rotationConfig.enabled || !this.isSessionConnected()) return;

        // 1) If ChatGPT showed the context-limit message/popup at the end of the turn, switch now.
        const limit = this.checkContextLimit();
        if (limit.limitReached && (this.rotationConfig.forceSwitchOnPopup || !limit.popupDetected)) {
            await this.performSwitchAndReload(
                limit.popupDetected ? 'post_turn_popup' : 'post_turn_limit',
                { popupNewChatButton: limit.popupNewChatButton }
            );
            return;
        }

        // 2) Loop: every N conversations (default 3), emit an in-chat summary prompt and save to storage.
        if (this.turnsSinceLastSummary >= this.rotationConfig.summaryIntervalTurns) {
            const summaryRes = await this.runAndStoreInChatSummary('auto_batch');
            if (summaryRes.hitLimit) {
                await this.performSwitchAndReload('summary_hit_limit', {
                    popupNewChatButton: summaryRes.popupNewChatButton,
                });
            }
        }
    }

    async start(
        payload: StartPayload,
        attempt = 1,
        hasSwitchedForTask = false
    ): Promise<void> {
        const { text, outputFormat } = payload;
        this.outputFormat = outputFormat || 'plain';
        if (attempt === 1 && !hasSwitchedForTask) {
            this.switchedAwayForCurrentTask = false;
        }

        // Trigger #1: Context limit message/popup visible before sending
        if (this.rotationConfig.enabled && !hasSwitchedForTask) {
            const preCheck = this.checkContextLimit();
            if (preCheck.limitReached) {
                const { switchedToNewTab } = await this.performSwitchAndReload(
                    preCheck.popupDetected ? 'pre_send_popup' : 'pre_send_limit',
                    { popupNewChatButton: preCheck.popupNewChatButton }
                );
                if (this.isTaskAborted(payload.uuid)) return;
                if (switchedToNewTab) {
                    this.switchedAwayForCurrentTask = true;
                    this.finishTask();
                    return;
                }
                await this.start(payload, 1, true);
                return;
            }
        }

        const previousResponseCount = this.getAssistantTurnElements().length;
        const previousUserCount = this.queryAll('userMessage').length;
        const previousLastResponseEl = this.getLastResponse() || null;
        setOccupied(true, 'TASK RUNNING');
        const submitted = await this.submitPromptText(text, {
            chunks: payload.streamChunks,
            signature: payload.streamSignature,
        });
        if (this.isTaskAborted(payload.uuid)) return;

        if (!submitted) {
            // Confirm prompt wasn't actually delivered before retrying
            const deliveredAnyway =
                this.getAssistantTurnElements().length > previousResponseCount ||
                this.queryAll('userMessage').length > previousUserCount ||
                Boolean(this.queryFirst('composingState'));
            if (deliveredAnyway) {
                log('ChatGPT prompt already delivered despite submit check timeout; observing response...');
                this.observeOpenAIResponse(
                    payload,
                    previousResponseCount,
                    attempt,
                    hasSwitchedForTask,
                    previousLastResponseEl,
                    previousUserCount
                );
                return;
            }

            this.extendTaskTimeout(120_000);
            if (attempt < 2) {
                log('ChatGPT submit failed on attempt 1, retrying attempt 2...');
                setOccupied(true, 'RETRYING (2/2)...');
                await sleep(400);
                if (this.isTaskAborted(payload.uuid)) return;
                await this.start(payload, 2, hasSwitchedForTask);
                return;
            }

            if (this.rotationConfig.enabled && !hasSwitchedForTask) {
                log('ChatGPT unreachable on 2nd attempt, forcing tab switch...');
                const { switchedToNewTab } = await this.performSwitchAndReload('unreachable_2nd_attempt');
                if (this.isTaskAborted(payload.uuid)) return;
                if (switchedToNewTab) {
                    this.switchedAwayForCurrentTask = true;
                    this.finishTask();
                    return;
                }
                await this.start(payload, 1, true);
                return;
            }

            log('ChatGPT input not found after switch');
            this.send({ type: 'stop' });
            this.finishTask();
            return;
        }

        log(`Started observing OpenAI response (attempt ${attempt})...`);
        await sleep(200);
        this.observeOpenAIResponse(
            payload,
            previousResponseCount,
            attempt,
            hasSwitchedForTask,
            previousLastResponseEl,
            previousUserCount
        );
    }

    private observeOpenAIResponse(
        activePayload?: StartPayload,
        previousResponseCount = 0,
        attempt = 1,
        hasSwitchedForTask = false,
        previousLastResponseEl: Element | null = null,
        previousUserCount = 0
    ) {
        setOccupied(true, 'TASK RUNNING');
        let lastLen = 0;
        let lastEmittedText = '';
        let handlingRecovery = false;
        let responseStarted = false;
        let hasNewTurn = false;
        let completionPending = false;
        let completed = false;
        this.observer?.disconnect();

        const emitStreamingAnswer = (rawText: string) => {
            if (!rawText) return;
            const candidate =
                this.outputFormat === 'markdown'
                    ? extractStableStreamingMarkdown(rawText)
                    : rawText;
            if (!candidate) return;
            if (candidate.length > lastEmittedText.length && candidate.startsWith(lastEmittedText)) {
                lastEmittedText = candidate;
                this.send({
                    type: 'answer',
                    data: {
                        text: candidate,
                        complete: false,
                    },
                });
            }
        };

        let reachWatchdog: ReturnType<typeof setTimeout> | undefined;
        let pollTimer: ReturnType<typeof setInterval> | undefined;
        const clearWatchers = () => {
            if (reachWatchdog) {
                clearTimeout(reachWatchdog);
                reachWatchdog = undefined;
            }
            if (pollTimer) {
                clearInterval(pollTimer);
                pollTimer = undefined;
            }
            this.observer?.disconnect();
        };

        const handleUnreachableOrLimit = async (
            reason: 'limit' | 'unreachable',
            popupBtn?: HTMLElement | null
        ) => {
            if (handlingRecovery || completed) return;
            handlingRecovery = true;
            clearWatchers();

            if (!activePayload) {
                this.send({ type: 'stop' });
                this.finishTask();
                return;
            }

            this.extendTaskTimeout(120_000);

            if (reason === 'unreachable' && attempt < 2) {
                log('No reach/error on attempt 1, retrying attempt 2 in current tab...');
                setOccupied(true, 'RETRYING (2/2)...');
                await sleep(300);
                if (this.isTaskAborted(activePayload.uuid)) return;
                await this.start(activePayload, 2, hasSwitchedForTask);
                return;
            }

            if (this.rotationConfig.enabled && !hasSwitchedForTask) {
                const { switchedToNewTab } = await this.performSwitchAndReload(
                    reason === 'limit' ? 'mid_request_limit' : 'unreachable_2nd_attempt',
                    { popupNewChatButton: popupBtn }
                );
                if (this.isTaskAborted(activePayload.uuid)) return;
                if (switchedToNewTab) {
                    this.switchedAwayForCurrentTask = true;
                    this.finishTask();
                    return;
                }
                await this.start(activePayload, 1, true);
                return;
            }

            this.send({ type: 'stop' });
            this.finishTask();
        };

        if (activePayload) {
            reachWatchdog = setTimeout(() => {
                const deliveredNow =
                    Boolean(this.queryFirst('composingState')) ||
                    this.queryAll('userMessage').length > previousUserCount ||
                    this.getAssistantTurnElements().length > previousResponseCount ||
                    (Boolean(this.getLastResponse()) && (this.getLastResponse() || null) !== previousLastResponseEl);
                if (deliveredNow) {
                    responseStarted = true;
                    return;
                }
                if (!responseStarted && !handlingRecovery && !completed) {
                    void handleUnreachableOrLimit('unreachable');
                }
            }, this.rotationConfig.reachTimeoutMs);
        }

        const evaluate = async () => {
            if (handlingRecovery || completed) return;

            const composing = Boolean(this.queryFirst('composingState'));
            const currentCount = this.getAssistantTurnElements().length;
            const currentUserCount = this.queryAll('userMessage').length;
            const currentLastEl = this.getLastResponse() || null;

            // User turn appeared in ChatGPT thread -> prompt reached ChatGPT, do not retry/re-send
            if (currentUserCount > previousUserCount) {
                responseStarted = true;
                if (reachWatchdog) {
                    clearTimeout(reachWatchdog);
                    reachWatchdog = undefined;
                }
            }

            if (
                composing ||
                currentCount > previousResponseCount ||
                (Boolean(currentLastEl) && currentLastEl !== previousLastResponseEl)
            ) {
                hasNewTurn = true;
                responseStarted = true;
                if (reachWatchdog) {
                    clearTimeout(reachWatchdog);
                    reachWatchdog = undefined;
                }
            }

            if (composing) {
                this.extendTaskTimeout(120_000);
            }

            // Trigger #1: Context limit message/popup appeared
            if (this.rotationConfig.enabled && !hasSwitchedForTask) {
                const limit = this.checkContextLimit();
                const noNewResponse = !hasNewTurn && !composing;
                if (limit.limitReached && (limit.popupDetected || noNewResponse)) {
                    await handleUnreachableOrLimit('limit', limit.popupNewChatButton);
                    return;
                }
            }

            // Trigger #2: General delivery/stream error before response started
            if (!responseStarted) {
                const generalErr = detectChatGPTGeneralError(
                    document,
                    this.getSelectorList('contextLimitBanner')
                );
                if (generalErr.hasError) {
                    await handleUnreachableOrLimit('unreachable');
                    return;
                }
            }

            // Never extract or emit the previous turn's response before the new turn appears
            if (!hasNewTurn) {
                return;
            }

            const data = await this.extractResponseText();
            if (data.text.length > lastLen) {
                responseStarted = true;
                this.extendTaskTimeout(120_000);
                lastLen = data.text.length;
                emitStreamingAnswer(data.text);
            }

            if (!completionPending && this.isResponseComplete()) {
                completionPending = true;
                const snapshotLen = data.text.length;

                await sleep(500);
                if (handlingRecovery || completed || this.stopped) {
                    completionPending = false;
                    return;
                }
                if (this.queryFirst('composingState') || !this.isResponseComplete()) {
                    completionPending = false;
                    return;
                }

                const midData = await this.extractResponseText();
                if (midData.text.length > snapshotLen) {
                    lastLen = midData.text.length;
                    this.extendTaskTimeout(120_000);
                    emitStreamingAnswer(midData.text);
                    completionPending = false;
                    return;
                }

                // Second stability check so brief thinking/tool pauses don't cut off SSE
                await sleep(350);
                if (handlingRecovery || completed || this.stopped) {
                    completionPending = false;
                    return;
                }
                if (this.queryFirst('composingState') || !this.isResponseComplete()) {
                    completionPending = false;
                    return;
                }

                const finalData = await this.extractResponseText();
                if (finalData.text.length > midData.text.length) {
                    lastLen = finalData.text.length;
                    this.extendTaskTimeout(120_000);
                    emitStreamingAnswer(finalData.text);
                    completionPending = false;
                    return;
                }

                completed = true;
                clearWatchers();
                this.totalTurnsInThread += 1;
                this.turnsSinceLastSummary += 1;
                this.send({
                    type: 'answer',
                    data: {
                        text: finalData.text,
                        complete: true,
                    },
                });

                this.send({ type: 'stop' });
                this.lastText = finalData.text;
                this.finishTask();
            }
        };

        pollTimer = setInterval(() => {
            void evaluate();
        }, 300);

        super.observe(() => {
            void evaluate();
        });
        void evaluate();
    }
}
