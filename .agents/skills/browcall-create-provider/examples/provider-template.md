# Provider Adapter Template (Modeled on `OpenAIContentApp`)

Copy this template to `apps/extension/src/content/<provider>/<provider>.ts`, replace all `<Provider>` / `<HostKey>` / `<domain>` placeholders, and pair it with `apps/extension/src/content/<provider>/index.ts`:

```ts
export * from './<provider>';
```

> If the provider also needs context-limit detection, in-tab summarization, and automatic tab switching, add the optional rotation methods documented in [openai-reference-patterns.md](../references/openai-reference-patterns.md) and mirror [openai.ts](../../../../apps/extension/src/content/openai/openai.ts).

```ts
import { log, sleep } from '../../common/utils';
import { setOccupied } from '../../common/dom';
import { ContentAppAbstract } from '../content.abstract';
import { Host, StartPayload } from '../../common/interface';
import { DEFAULT_SELECTORS } from '../../common/selectors';
import {
    computeSignatureSync,
    PromptTextSignature,
} from '../../common/workers/prompt-stream-worker';
import { DecoderPlain } from '../../common/html-decoder/decoder-plain';
import { DecoderMarkdown } from '../../common/html-decoder/decoder-markdown';
import { DecoderJson } from '../../common/html-decoder/decoder-json';

const STREAM_SLICE_THRESHOLD = 2_500;
const DEFAULT_REACH_TIMEOUT_MS = 15_000;

export class <Provider>ContentApp extends ContentAppAbstract {
    readonly host = Host.<HostKey>;

    constructor() {
        super();
        this.selectors = { ...DEFAULT_SELECTORS[Host.<HostKey>] };
    }

    // ------------------------------------------------------------------
    // Visibility-aware selector helpers
    // ------------------------------------------------------------------

    private isElementDisplayed(el: Element | null): el is HTMLElement {
        if (!el || !(el instanceof HTMLElement)) return false;
        if (!el.isConnected || el.hidden) return false;
        const style =
            typeof window !== 'undefined' && window.getComputedStyle
                ? window.getComputedStyle(el)
                : el.style;
        if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') {
            return false;
        }
        // In real browser layouts (not layoutless jsdom), reject off-screen or 0-size elements
        if (
            typeof document !== 'undefined' &&
            document.body &&
            document.body.getBoundingClientRect().width > 0
        ) {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0) {
                return false;
            }
        }
        return true;
    }

    private isInsideHiddenPane(el: Element | null): boolean {
        if (!el) return true;
        if (el.closest('[style*="display: none"]')) return true;
        if (el instanceof HTMLElement && !this.isElementDisplayed(el)) return true;
        return false;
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
                const visible = matches.find((el) => !this.isInsideHiddenPane(el));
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
        return this.queryAll('response');
    }

    // ------------------------------------------------------------------
    // Extraction & completion state
    // ------------------------------------------------------------------

    getLastResponse(): Element | undefined {
        const key = this.outputFormat === 'image' ? 'agentBlockImage' : 'response';
        const responseEls = this.queryAll(key);
        return responseEls[responseEls.length - 1];
    }

    removeIgnoredClasses(rootEl: Element): Element {
        const ignoreSelector = this.getSelector('ignoreClasses');
        if (!ignoreSelector) return rootEl;
        rootEl.querySelectorAll(ignoreSelector).forEach((el) => el.remove());
        return rootEl;
    }

    async extractResponseText(): Promise<{ text: string; citations: any[] }> {
        const responseEl = this.getLastResponse();
        if (!responseEl) {
            return { text: '', citations: [] };
        }

        const filteredEl = this.removeIgnoredClasses(responseEl.cloneNode(true) as Element);
        switch (this.outputFormat) {
            case 'markdown': {
                const text = await new DecoderMarkdown().decode(filteredEl);
                return { text, citations: [] };
            }
            case 'plain': {
                const text = await new DecoderPlain().decode(filteredEl);
                return { text, citations: [] };
            }
            case 'json': {
                const text = await new DecoderJson().decode(filteredEl);
                return { text, citations: [] };
            }
            case 'image': {
                const imgEl = responseEl.querySelector('img') as HTMLImageElement | null;
                return { text: imgEl?.src || '', citations: [] };
            }
            default: {
                log('Unknown output format:', this.outputFormat);
                return { text: '', citations: [] };
            }
        }
    }

    private findTurnCompletionMarker(responseEl: Element, lastNodeSelector: string): Element | null {
        const allResponses = this.getAssistantTurnElements();
        let node: Element | null = responseEl;

        while (node && node !== document.body && node !== document.documentElement) {
            let containedResponses = 0;
            for (const resp of allResponses) {
                if (node.contains(resp)) {
                    containedResponses += 1;
                    if (containedResponses > 1) return null;
                }
            }

            try {
                const markers = Array.from(node.querySelectorAll(lastNodeSelector));
                const validMarker = markers.find((el) => !el.closest('[style*="display: none"]'));
                if (validMarker) return validMarker;
            } catch {
                return null;
            }

            node = node.parentElement;
        }

        return null;
    }

    isResponseComplete(): boolean {
        if (this.queryFirst('composingState')) return false;

        const lastResponse = this.getLastResponse();
        if (!lastResponse) return false;

        const lastNodeSelector = this.getSelector('lastNode');
        if (!lastNodeSelector) {
            // Adjust if the provider lacks a dedicated completion marker inside the turn.
            return true;
        }
        return Boolean(this.findTurnCompletionMarker(lastResponse, lastNodeSelector));
    }

    async setMode(_mode: any): Promise<void> {
        // Implement if the provider supports mode switching (e.g., Search / Research / Reasoning).
    }

    // ------------------------------------------------------------------
    // Prompt insertion & large-payload streaming
    // ------------------------------------------------------------------

    private resolveEditableInput(inputEl: HTMLElement | null): HTMLElement | null {
        if (!inputEl) return null;
        if (inputEl instanceof HTMLTextAreaElement || inputEl instanceof HTMLInputElement) {
            return inputEl;
        }
        return (inputEl.closest('[contenteditable="true"]') as HTMLElement | null) || inputEl;
    }

    private readInputText(inputEl: HTMLElement): string {
        const target = this.resolveEditableInput(inputEl) || inputEl;
        if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
            return target.value || '';
        }
        return target.textContent || '';
    }

    private sameNormalizedText(a: string, b: string): boolean {
        const norm = (s: string) => s.replace(/\s+/g, '');
        return norm(a) === norm(b);
    }

    private yieldFrame(): Promise<void> {
        if (typeof requestAnimationFrame === 'function') {
            return new Promise<void>((resolve) => {
                let settled = false;
                const fallback = setTimeout(() => {
                    if (!settled) {
                        settled = true;
                        resolve();
                    }
                }, 32);
                requestAnimationFrame(() => {
                    if (!settled) {
                        settled = true;
                        clearTimeout(fallback);
                        resolve();
                    }
                });
            });
        }
        return sleep(0);
    }

    private async sameSignature(actualText: string, expected: PromptTextSignature): Promise<boolean> {
        const sig =
            actualText.length <= 16_384
                ? computeSignatureSync(actualText)
                : await this.promptStreamWorker.computeSignature(actualText);
        return sig.nonWsLength === expected.nonWsLength && sig.hash === expected.hash;
    }

    private countNonWhitespace(text: string): number {
        let count = 0;
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (
                code <= 32 ||
                code === 160 ||
                code === 8203 ||
                code === 8232 ||
                code === 8233 ||
                code === 65279
            ) {
                continue;
            }
            count += 1;
        }
        return count;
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
        if (expectedSig.nonWsLength === 0) return this.countNonWhitespace(actualText) === 0;

        const actualNonWs = this.countNonWhitespace(actualText);
        if (actualNonWs === expectedSig.nonWsLength) {
            if (await this.sameSignature(actualText, expectedSig)) return true;
        }

        const minAccepted = Math.floor(expectedSig.nonWsLength * 0.85);
        const maxAccepted = Math.ceil(expectedSig.nonWsLength * 1.05);
        if (actualNonWs < minAccepted || actualNonWs > maxAccepted) return false;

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

    private appendLinesFragment(editorEl: HTMLElement, text: string): void {
        const fragment = document.createDocumentFragment();
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (i === lines.length - 1 && line === '' && text.endsWith('\n')) {
                continue;
            }
            const p = document.createElement('p');
            if (line.length > 0) {
                p.textContent = line;
            } else {
                p.appendChild(document.createElement('br'));
            }
            fragment.appendChild(p);
        }
        editorEl.appendChild(fragment);
    }

    private async clearAndSetInputText(
        inputEl: HTMLElement,
        text: string,
        precomputed?: { chunks?: string[]; signature?: PromptTextSignature }
    ): Promise<void> {
        const editorEl = this.resolveEditableInput(inputEl) || inputEl;
        editorEl.focus();

        if (editorEl instanceof HTMLTextAreaElement || editorEl instanceof HTMLInputElement) {
            editorEl.value = '';
            editorEl.value = text;
            editorEl.dispatchEvent(new Event('input', { bubbles: true }));
            editorEl.dispatchEvent(new Event('change', { bubbles: true }));
            return;
        }

        if (text.length <= STREAM_SLICE_THRESHOLD) {
            let inserted = false;
            try {
                if (typeof document.execCommand === 'function') {
                    const selection = window.getSelection?.();
                    const range = document.createRange();
                    range.selectNodeContents(editorEl);
                    selection?.removeAllRanges();
                    selection?.addRange(range);
                    document.execCommand('delete', false);
                    if (this.readInputText(editorEl).trim().length > 0) {
                        editorEl.textContent = '';
                    }
                    inserted = document.execCommand('insertText', false, text);
                }
            } catch {
                inserted = false;
            }

            if (inserted && this.sameNormalizedText(this.readInputText(editorEl), text)) {
                return;
            }

            try {
                if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
                    const dt = new DataTransfer();
                    dt.setData('text/plain', text);
                    editorEl.textContent = '';
                    editorEl.dispatchEvent(
                        new ClipboardEvent('paste', {
                            bubbles: true,
                            cancelable: true,
                            clipboardData: dt,
                        })
                    );
                    if (this.sameNormalizedText(this.readInputText(editorEl), text)) {
                        return;
                    }
                }
            } catch {
                // ignore ClipboardEvent failures
            }

            const hasLayout =
                typeof document !== 'undefined' &&
                Boolean(document.body && document.body.getBoundingClientRect().width > 0);
            editorEl.textContent = '';
            if (hasLayout && text.includes('\n')) {
                this.appendLinesFragment(editorEl, text);
            } else {
                editorEl.textContent = text;
            }
            this.dispatchInputEvent(editorEl, text);
            return;
        }

        const prepared =
            precomputed?.chunks?.length && precomputed?.signature
                ? { chunks: precomputed.chunks, signature: precomputed.signature }
                : await this.promptStreamWorker.prepareChunks(text, STREAM_SLICE_THRESHOLD);

        const { chunks, signature: expectedSig } = prepared;
        this.clearContentEditable(editorEl);

        // Strategy 1: Streaming execCommand('insertText')
        let execWorked = false;
        if (typeof document.execCommand === 'function' && chunks.length > 0) {
            try {
                for (let i = 0; i < chunks.length; i++) {
                    this.extendTaskTimeout(120_000);
                    if (chunks.length > 2) {
                        setOccupied(true, this.formatParsingProgress(i, chunks.length));
                    }
                    editorEl.focus();
                    const ok = document.execCommand('insertText', false, chunks[i]);
                    if (i === 0) {
                        execWorked = Boolean(ok && this.readInputText(editorEl).trim().length > 0);
                        if (!execWorked) break;
                    }
                    if (i + 1 < chunks.length) await this.yieldFrame();
                }
            } catch {
                execWorked = false;
            }
        }
        if (execWorked) {
            if (chunks.length > 2) setOccupied(true, 'VERIFYING INPUT...');
            if (await this.matchesInsertedText(this.readInputText(editorEl), expectedSig, text)) {
                return;
            }
        }

        // Strategy 2: Streaming ClipboardEvent('paste')
        let pasteWorked = false;
        if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined' && chunks.length > 0) {
            try {
                editorEl.textContent = '';
                for (let i = 0; i < chunks.length; i++) {
                    this.extendTaskTimeout(120_000);
                    if (chunks.length > 2) {
                        setOccupied(true, this.formatParsingProgress(i, chunks.length));
                    }
                    editorEl.focus();
                    const dt = new DataTransfer();
                    dt.setData('text/plain', chunks[i]);
                    editorEl.dispatchEvent(
                        new ClipboardEvent('paste', {
                            bubbles: true,
                            cancelable: true,
                            clipboardData: dt,
                        })
                    );
                    if (i === 0) {
                        pasteWorked = this.readInputText(editorEl).trim().length > 0;
                        if (!pasteWorked) break;
                    }
                    if (i + 1 < chunks.length) await this.yieldFrame();
                }
            } catch {
                pasteWorked = false;
            }
        }
        if (pasteWorked) {
            if (chunks.length > 2) setOccupied(true, 'VERIFYING INPUT...');
            if (await this.matchesInsertedText(this.readInputText(editorEl), expectedSig, text)) {
                return;
            }
        }

        // Strategy 3: Time-sliced DocumentFragment insertion
        const hasLayout =
            typeof document !== 'undefined' &&
            Boolean(document.body && document.body.getBoundingClientRect().width > 0);
        editorEl.textContent = '';
        for (let i = 0; i < chunks.length; i++) {
            this.extendTaskTimeout(120_000);
            if (chunks.length > 2) {
                setOccupied(true, this.formatParsingProgress(i, chunks.length));
            }
            if (hasLayout && chunks[i].includes('\n')) {
                this.appendLinesFragment(editorEl, chunks[i]);
            } else {
                editorEl.appendChild(document.createTextNode(chunks[i]));
            }
            if (i + 1 < chunks.length) await this.yieldFrame();
        }
        if (chunks.length > 2) setOccupied(true, 'VERIFYING INPUT...');
        this.dispatchInputEvent(editorEl, text.slice(0, 512));
    }

    private clearContentEditable(editorEl: HTMLElement): void {
        try {
            if (typeof document.execCommand === 'function') {
                const selection = window.getSelection?.();
                const range = document.createRange();
                range.selectNodeContents(editorEl);
                selection?.removeAllRanges();
                selection?.addRange(range);
                document.execCommand('delete', false);
            }
        } catch {
            // ignore
        }
        if (this.readInputText(editorEl).trim().length > 0) {
            editorEl.textContent = '';
        }
    }

    private dispatchInputEvent(editorEl: HTMLElement, data: string): void {
        try {
            editorEl.dispatchEvent(
                new InputEvent('input', {
                    bubbles: true,
                    inputType: 'insertText',
                    data,
                })
            );
        } catch {
            editorEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }

    // ------------------------------------------------------------------
    // Verified submission
    // ------------------------------------------------------------------

    private findEnabledSendButton(scopeRoot?: Element | null): HTMLButtonElement | null {
        const root: ParentNode = scopeRoot || document;
        for (const sel of this.getSelectorList('composingBtn')) {
            if (!sel) continue;
            try {
                const matches = Array.from(root.querySelectorAll<HTMLButtonElement>(sel)).filter(
                    (btn) => !btn.closest('[style*="display: none"]')
                );
                const enabledVisible = matches.find(
                    (btn) =>
                        !btn.disabled &&
                        btn.getAttribute('aria-disabled') !== 'true' &&
                        this.isElementDisplayed(btn)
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
        const initialInput = this.resolveEditableInput(
            (this.queryFirst('input') || this.queryFirst('inputP')) as HTMLElement | null
        );
        if (!initialInput) return false;

        const initialAssistantCount = this.getAssistantTurnElements().length;
        const initialUserCount = this.queryAll('userMessage').length;
        const expectedSig =
            precomputed?.signature ||
            (text.length <= 16_384
                ? computeSignatureSync(text)
                : await this.promptStreamWorker.computeSignature(text));

        const hasSubmittedSignal = () => {
            const currentInput = this.resolveEditableInput(
                (this.queryFirst('input') || this.queryFirst('inputP')) as HTMLElement | null
            );
            const inputCleared = Boolean(
                currentInput && this.readInputText(currentInput).trim().length === 0
            );
            const streaming = Boolean(this.queryFirst('composingState'));
            const newAssistant = this.getAssistantTurnElements().length > initialAssistantCount;
            const newUser = this.queryAll('userMessage').length > initialUserCount;
            return inputCleared || streaming || newAssistant || newUser;
        };

        const dispatchEnter = (target: HTMLElement) => {
            target.focus();
            target.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: 'Enter',
                    code: 'Enter',
                    keyCode: 13,
                    which: 13,
                    bubbles: true,
                    cancelable: true,
                })
            );
            target.dispatchEvent(
                new KeyboardEvent('keyup', {
                    key: 'Enter',
                    code: 'Enter',
                    keyCode: 13,
                    which: 13,
                    bubbles: true,
                    cancelable: true,
                })
            );
        };

        for (let submitAttempt = 0; submitAttempt < 3; submitAttempt++) {
            const targetInput = this.resolveEditableInput(
                (this.queryFirst('input') || this.queryFirst('inputP')) as HTMLElement | null
            );
            if (!targetInput) return false;

            const currentText = this.readInputText(targetInput);
            const alreadyMatches =
                submitAttempt > 0 && (await this.matchesInsertedText(currentText, expectedSig, text));
            if (!alreadyMatches) {
                await this.clearAndSetInputText(targetInput, text, precomputed);
            } else {
                targetInput.focus();
                targetInput.dispatchEvent(new Event('input', { bubbles: true }));
            }

            setOccupied(true, 'SUBMITTING...');

            const composerForm = targetInput.closest('form');
            let submitBtn: HTMLButtonElement | null = null;
            const btnDeadline = Date.now() + 2500;
            while (Date.now() < btnDeadline) {
                submitBtn = this.findEnabledSendButton(composerForm) || this.findEnabledSendButton();
                if (submitBtn) break;
                await sleep(100);
            }

            if (submitBtn) {
                submitBtn.click();
            } else {
                dispatchEnter(targetInput);
            }

            const verifyDeadline = Date.now() + 2500;
            while (Date.now() < verifyDeadline) {
                if (hasSubmittedSignal()) return true;
                await sleep(120);
            }

            if (this.readInputText(targetInput).trim().length === 0) {
                return true;
            }

            if (submitBtn) {
                dispatchEnter(targetInput);
                await sleep(300);
                if (hasSubmittedSignal()) return true;
            }
        }

        return false;
    }

    // ------------------------------------------------------------------
    // Main entry & stabilized response observation
    // ------------------------------------------------------------------

    async start(payload: StartPayload, attempt = 1): Promise<void> {
        const { text, outputFormat } = payload;
        this.outputFormat = outputFormat || 'plain';

        const previousResponseCount = this.getAssistantTurnElements().length;
        const previousUserCount = this.queryAll('userMessage').length;
        const previousLastResponseEl = this.getLastResponse() || null;

        setOccupied(true, 'TASK RUNNING');
        const submitted = await this.submitPromptText(text, {
            chunks: payload.streamChunks,
            signature: payload.streamSignature,
        });

        if (!submitted) {
            const deliveredAnyway =
                this.getAssistantTurnElements().length > previousResponseCount ||
                this.queryAll('userMessage').length > previousUserCount ||
                Boolean(this.queryFirst('composingState'));
            if (deliveredAnyway) {
                log('<Provider> prompt delivered despite submit timeout; observing...');
                this.observeResponse(
                    payload,
                    previousResponseCount,
                    attempt,
                    previousLastResponseEl,
                    previousUserCount
                );
                return;
            }

            this.extendTaskTimeout(120_000);
            if (attempt < 2) {
                log('<Provider> submit failed on attempt 1, retrying...');
                setOccupied(true, 'RETRYING (2/2)...');
                await sleep(400);
                await this.start(payload, 2);
                return;
            }

            log('<Provider> input unreachable after 2 attempts');
            this.send({ type: 'stop' });
            this.finishTask();
            return;
        }

        await sleep(200);
        this.observeResponse(
            payload,
            previousResponseCount,
            attempt,
            previousLastResponseEl,
            previousUserCount
        );
    }

    private observeResponse(
        activePayload: StartPayload,
        previousResponseCount = 0,
        attempt = 1,
        previousLastResponseEl: Element | null = null,
        previousUserCount = 0
    ): void {
        setOccupied(true, 'TASK RUNNING');
        let lastLen = 0;
        let handlingRecovery = false;
        let responseStarted = false;
        let hasNewTurn = false;
        let completionPending = false;
        let completed = false;
        this.observer?.disconnect();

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

        const handleUnreachable = async () => {
            if (handlingRecovery || completed) return;
            handlingRecovery = true;
            clearWatchers();
            this.extendTaskTimeout(120_000);

            if (attempt < 2) {
                setOccupied(true, 'RETRYING (2/2)...');
                await sleep(300);
                await this.start(activePayload, 2);
                return;
            }

            this.send({ type: 'stop' });
            this.finishTask();
        };

        reachWatchdog = setTimeout(() => {
            const deliveredNow =
                Boolean(this.queryFirst('composingState')) ||
                this.queryAll('userMessage').length > previousUserCount ||
                this.getAssistantTurnElements().length > previousResponseCount ||
                (Boolean(this.getLastResponse()) &&
                    (this.getLastResponse() || null) !== previousLastResponseEl);
            if (deliveredNow) {
                responseStarted = true;
                return;
            }
            if (!responseStarted && !handlingRecovery && !completed) {
                void handleUnreachable();
            }
        }, DEFAULT_REACH_TIMEOUT_MS);

        const evaluate = async () => {
            if (handlingRecovery || completed || this.stopped) return;

            const composing = Boolean(this.queryFirst('composingState'));
            const currentCount = this.getAssistantTurnElements().length;
            const currentUserCount = this.queryAll('userMessage').length;
            const currentLastEl = this.getLastResponse() || null;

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

            if (!hasNewTurn) return;

            const data = await this.extractResponseText();
            if (data.text.length > lastLen) {
                responseStarted = true;
                this.extendTaskTimeout(120_000);
                lastLen = data.text.length;
                this.send({
                    type: 'answer',
                    data: { text: data.text, complete: false },
                });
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
                    this.send({
                        type: 'answer',
                        data: { text: midData.text, complete: false },
                    });
                    completionPending = false;
                    return;
                }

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
                    this.send({
                        type: 'answer',
                        data: { text: finalData.text, complete: false },
                    });
                    completionPending = false;
                    return;
                }

                completed = true;
                clearWatchers();
                this.send({
                    type: 'answer',
                    data: { text: finalData.text, complete: true },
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
```
