import { sleep } from '../../common/utils';
import {
    computeSignatureSync,
    PromptStreamWorkerClient,
    PromptTextSignature,
} from '../../common/workers/prompt-stream-worker';

export interface DomComposerOptions {
    worker: PromptStreamWorkerClient;
    streamChunks?: string[];
    streamSignature?: PromptTextSignature;
    extendTimeout?: (extraMs?: number) => void;
    onProgress?: (label: string) => void;
}

function isElementDisplayed(el: Element | null): el is HTMLElement {
    if (!el || !(el instanceof HTMLElement)) return false;
    if (!el.isConnected || el.hidden) return false;
    const style =
        typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
            ? window.getComputedStyle(el)
            : el.style;
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') {
        return false;
    }
    if (typeof document !== 'undefined' && document.body?.getBoundingClientRect().width > 0) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
    }
    return true;
}

export function resolveEditableInput(inputEl: HTMLElement | null): HTMLElement | null {
    if (!inputEl) return null;
    if (inputEl instanceof HTMLTextAreaElement || inputEl instanceof HTMLInputElement) {
        return inputEl;
    }
    return (inputEl.closest('[contenteditable="true"]') as HTMLElement | null) || inputEl;
}

export function readInputText(inputEl: HTMLElement): string {
    const target = resolveEditableInput(inputEl) || inputEl;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
        return target.value || '';
    }
    return target.textContent || '';
}

function sameNormalizedText(a: string, b: string): boolean {
    return a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
}

async function sameSignature(
    actualText: string,
    expected: PromptTextSignature,
    worker: PromptStreamWorkerClient
): Promise<boolean> {
    const sig =
        actualText.length <= 16_384
            ? computeSignatureSync(actualText)
            : await worker.computeSignature(actualText);
    return sig.nonWsLength === expected.nonWsLength && sig.hash === expected.hash;
}

function yieldFrame(): Promise<void> {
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

function appendLinesFragment(editorEl: HTMLElement, text: string): void {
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

function clearEditor(editorEl: HTMLElement): void {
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
        // ignore execCommand delete errors
    }
    if (readInputText(editorEl).trim().length > 0) {
        editorEl.textContent = '';
    }
}

/**
 * Inserts arbitrarily large prompts into textarea/input/contenteditable editors
 * without freezing the page, using chunked execCommand -> ClipboardEvent -> <p> fallback.
 */
export async function setEditorTextResilient(
    inputEl: HTMLElement,
    text: string,
    options: DomComposerOptions
): Promise<void> {
    const editorEl = resolveEditableInput(inputEl) || inputEl;
    editorEl.focus();

    if (editorEl instanceof HTMLTextAreaElement || editorEl instanceof HTMLInputElement) {
        editorEl.value = '';
        editorEl.value = text;
        editorEl.dispatchEvent(new Event('input', { bubbles: true }));
        editorEl.dispatchEvent(new Event('change', { bubbles: true }));
        return;
    }

    const STREAM_SLICE_THRESHOLD = 2_500;
    if (text.length <= STREAM_SLICE_THRESHOLD) {
        let inserted = false;
        try {
            if (typeof document.execCommand === 'function') {
                clearEditor(editorEl);
                inserted = document.execCommand('insertText', false, text);
            }
        } catch {
            inserted = false;
        }
        if (inserted && sameNormalizedText(readInputText(editorEl), text)) {
            editorEl.dispatchEvent(new Event('input', { bubbles: true }));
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
                if (sameNormalizedText(readInputText(editorEl), text)) {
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
            appendLinesFragment(editorEl, text);
        } else {
            editorEl.textContent = text;
        }
        try {
            editorEl.dispatchEvent(
                new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })
            );
        } catch {
            editorEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
    }

    const prepared =
        options.streamChunks?.length && options.streamSignature
            ? { chunks: options.streamChunks, signature: options.streamSignature }
            : await options.worker.prepareChunks(text, STREAM_SLICE_THRESHOLD);

    const { chunks, signature } = prepared;
    clearEditor(editorEl);

    if (typeof document.execCommand === 'function' && chunks.length > 0) {
        let execWorked = false;
        try {
            for (let i = 0; i < chunks.length; i++) {
                options.extendTimeout?.(120_000);
                if (chunks.length > 2) {
                    const pct = Math.round(((i + 1) / chunks.length) * 100);
                    options.onProgress?.(`PARSING INPUT ${pct}%`);
                }
                editorEl.focus();
                const ok = document.execCommand('insertText', false, chunks[i]);
                if (i === 0) {
                    execWorked = Boolean(ok && readInputText(editorEl).trim().length > 0);
                    if (!execWorked) break;
                }
                if (i + 1 < chunks.length) {
                    await yieldFrame();
                }
            }
        } catch {
            execWorked = false;
        }
        if (execWorked && (await sameSignature(readInputText(editorEl), signature, options.worker))) {
            editorEl.dispatchEvent(new Event('input', { bubbles: true }));
            return;
        }
    }

    if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined' && chunks.length > 0) {
        let pasteWorked = false;
        try {
            editorEl.textContent = '';
            for (let i = 0; i < chunks.length; i++) {
                options.extendTimeout?.(120_000);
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
                    pasteWorked = readInputText(editorEl).trim().length > 0;
                    if (!pasteWorked) break;
                }
                if (i + 1 < chunks.length) {
                    await yieldFrame();
                }
            }
        } catch {
            pasteWorked = false;
        }
        if (pasteWorked && (await sameSignature(readInputText(editorEl), signature, options.worker))) {
            return;
        }
    }

    const hasLayout =
        typeof document !== 'undefined' &&
        Boolean(document.body && document.body.getBoundingClientRect().width > 0);
    editorEl.textContent = '';
    for (let i = 0; i < chunks.length; i++) {
        options.extendTimeout?.(120_000);
        if (hasLayout && chunks[i].includes('\n')) {
            appendLinesFragment(editorEl, chunks[i]);
        } else {
            editorEl.appendChild(document.createTextNode(chunks[i]));
        }
        if (i + 1 < chunks.length) {
            await yieldFrame();
        }
    }
    editorEl.dispatchEvent(new Event('input', { bubbles: true }));
}

export function findEnabledButton(selectors: readonly string[], scopeRoot?: Element | null): HTMLButtonElement | null {
    const root: ParentNode = scopeRoot || document;
    for (const sel of selectors) {
        if (!sel) continue;
        try {
            const matches = Array.from(root.querySelectorAll<HTMLButtonElement>(sel)).filter(
                (btn) => !btn.closest('[style*="display: none"]')
            );
            const visible = matches.find(
                (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true' && isElementDisplayed(btn)
            );
            if (visible) return visible;
            const anyEnabled = matches.find(
                (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true'
            );
            if (anyEnabled) return anyEnabled;
        } catch {
            // ignore invalid selector
        }
    }
    return null;
}

export async function submitAndVerify(params: {
    getInput: () => HTMLElement | null;
    submitSelectors: readonly string[];
    hasSubmittedSignal: () => boolean;
    text: string;
    composerOptions: DomComposerOptions;
}): Promise<boolean> {
    const { getInput, submitSelectors, hasSubmittedSignal, text, composerOptions } = params;
    const expectedSig =
        composerOptions.streamSignature ||
        (text.length <= 16_384
            ? computeSignatureSync(text)
            : await composerOptions.worker.computeSignature(text));

    for (let attempt = 0; attempt < 3; attempt++) {
        const target = resolveEditableInput(getInput());
        if (!target) return false;

        const current = readInputText(target);
        const alreadySet =
            attempt > 0 && (await sameSignature(current, expectedSig, composerOptions.worker));
        if (!alreadySet) {
            await setEditorTextResilient(target, text, composerOptions);
        } else {
            target.focus();
            target.dispatchEvent(new Event('input', { bubbles: true }));
        }

        const form = target.closest('form');
        let submitBtn: HTMLButtonElement | null = null;
        const btnDeadline = Date.now() + 2200;
        while (Date.now() < btnDeadline) {
            submitBtn = findEnabledButton(submitSelectors, form) || findEnabledButton(submitSelectors);
            if (submitBtn) break;
            await sleep(100);
        }

        if (submitBtn) {
            submitBtn.click();
        } else {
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
        }

        const verifyDeadline = Date.now() + 2500;
        while (Date.now() < verifyDeadline) {
            if (hasSubmittedSignal()) {
                return true;
            }
            await sleep(120);
        }
    }

    return false;
}

/**
 * Trailing throttle helper for high-frequency MutationObserver DOM decoding.
 */
export function createTrailingThrottle(fn: () => void | Promise<void>, waitMs = 120): {
    trigger: () => void;
    cancel: () => void;
} {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastRunAt = 0;
    let running = false;
    let queued = false;

    const execute = async () => {
        if (running) {
            queued = true;
            return;
        }
        running = true;
        lastRunAt = Date.now();
        try {
            await fn();
        } finally {
            running = false;
            if (queued) {
                queued = false;
                trigger();
            }
        }
    };

    const trigger = () => {
        const elapsed = Date.now() - lastRunAt;
        if (elapsed >= waitMs && !timer && !running) {
            void execute();
            return;
        }
        if (timer) return;
        const delay = Math.max(0, waitMs - elapsed);
        timer = setTimeout(() => {
            timer = null;
            void execute();
        }, delay);
    };

    const cancel = () => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        queued = false;
    };

    return { trigger, cancel };
}
