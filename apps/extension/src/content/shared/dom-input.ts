import { sleep } from '../../common/utils';

export function isElementDisplayed(el: Element | null): el is HTMLElement {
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

export function isInsideHiddenPane(el: Element | null): boolean {
    if (!el) return true;
    return Boolean(
        el.closest('[style*="display: none"]') ||
        (el instanceof HTMLElement && !isElementDisplayed(el))
    );
}

export function hasBrowserLayout(): boolean {
    return (
        typeof document !== 'undefined' &&
        Boolean(document.body && document.body.getBoundingClientRect().width > 0)
    );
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

export function sameNormalizedText(a: string, b: string): boolean {
    return a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
}

export function yieldFrame(): Promise<void> {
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

export function appendLinesFragment(editorEl: HTMLElement, text: string): void {
    const fragment = document.createDocumentFragment();
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        // Avoid trailing empty line created by a chunk ending in '\n'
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

export function clearEditableElement(editorEl: HTMLElement): void {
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
    if (readInputText(editorEl).trim().length > 0) {
        editorEl.textContent = '';
    }
}

export function pasteTextViaClipboard(editorEl: HTMLElement, text: string): boolean {
    if (typeof DataTransfer === 'undefined' || typeof ClipboardEvent === 'undefined') {
        return false;
    }
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    editorEl.dispatchEvent(
        new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
        })
    );
    return true;
}

export function dispatchInputEvent(editorEl: HTMLElement, data: string): void {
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

export function dispatchEnterKey(target: HTMLElement, includeKeyUp = false): void {
    target.focus();
    const init: KeyboardEventInit = {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
    };
    target.dispatchEvent(new KeyboardEvent('keydown', init));
    if (includeKeyUp) {
        target.dispatchEvent(new KeyboardEvent('keyup', init));
    }
}
