import { Host } from '../common/interface';
import {
    DEFAULT_SELECTORS,
    generateSelectorCandidates,
    getResolvedSelectors,
    normalizeSelectorList,
    PROVIDER_DISPLAY_NAMES,
    ProviderSelectorMap,
    resetSelectorField,
    SELECTOR_FIELD_META,
    SelectorCandidate,
    SelectorValue,
    testSingleSelector,
    updateSingleSelector,
} from '../common/selectors';

const PICKER_HOST_ID = 'browcall-selector-picker';
const HIGHLIGHT_FLASH_ID = 'browcall-selector-flash';

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatSelectorInput(value: SelectorValue | undefined): string {
    if (!value) return '';
    return Array.isArray(value) ? value.join('\n') : value;
}

function parseSelectorInput(raw: string, preferArray: boolean): SelectorValue {
    const lines = raw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    if (lines.length === 0) return '';
    if (preferArray || lines.length > 1) {
        return lines;
    }
    return lines[0];
}

export function flashMatchedElements(value: SelectorValue): number {
    document.getElementById(HIGHLIGHT_FLASH_ID)?.remove();

    const test = testSingleSelector(value, document);
    if (!test.validSyntax || test.matchCount === 0) {
        return 0;
    }

    const rules = normalizeSelectorList(value);
    const matchedEls = new Set<Element>();
    for (const rule of rules) {
        try {
            document.querySelectorAll(rule).forEach((el) => matchedEls.add(el));
        } catch {
            // ignore invalid rule
        }
    }

    const container = document.createElement('div');
    container.id = HIGHLIGHT_FLASH_ID;
    const shadow = container.attachShadow({ mode: 'open' });

    const boxes = Array.from(matchedEls)
        .slice(0, 12)
        .map((el) => {
            const rect = el.getBoundingClientRect();
            return `<div style="position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;border:2px solid #10b981;background:rgba(16,185,129,0.14);border-radius:4px;pointer-events:none;box-sizing:border-box;z-index:2147483645;"></div>`;
        })
        .join('');

    shadow.innerHTML = boxes;
    document.documentElement.appendChild(container);
    setTimeout(() => container.remove(), 2000);
    return matchedEls.size;
}

export class SelectorPickerOverlay {
    private host: Host;
    private rootEl: HTMLDivElement | null = null;
    private shadow: ShadowRoot | null = null;
    private resolvedSelectors: ProviderSelectorMap = {};
    private selectedKey: string;
    private picking = true;
    private candidates: SelectorCandidate[] = [];
    private statusMessage = '';
    private statusError = false;

    private hoverBoxEl: HTMLDivElement | null = null;
    private hoverLabelEl: HTMLDivElement | null = null;
    private testLayerEl: HTMLDivElement | null = null;

    constructor(host: Host, initialKey?: string) {
        this.host = host;
        const fields = SELECTOR_FIELD_META[host] || [];
        this.selectedKey =
            initialKey && fields.some((f) => f.key === initialKey)
                ? initialKey
                : fields[0]?.key || '';
    }

    async open(initialKey?: string): Promise<void> {
        if (initialKey) {
            const fields = SELECTOR_FIELD_META[this.host] || [];
            if (fields.some((f) => f.key === initialKey)) {
                this.selectedKey = initialKey;
            }
        }

        this.resolvedSelectors = await getResolvedSelectors(this.host);
        if (!this.rootEl) {
            this.mount();
        }
        this.picking = true;
        this.candidates = [];
        this.statusMessage = 'Hover any element on the page and click to capture its selector.';
        this.statusError = false;
        this.renderPanel();
    }

    close(): void {
        document.removeEventListener('mousemove', this.handleMouseMove, true);
        document.removeEventListener('click', this.handleClick, true);
        document.removeEventListener('keydown', this.handleKeyDown, true);
        this.rootEl?.remove();
        this.rootEl = null;
        this.shadow = null;
        this.hoverBoxEl = null;
        this.hoverLabelEl = null;
        this.testLayerEl = null;
    }

    private mount(): void {
        document.getElementById(PICKER_HOST_ID)?.remove();

        const container = document.createElement('div');
        container.id = PICKER_HOST_ID;
        const shadow = container.attachShadow({ mode: 'open' });

        shadow.innerHTML = `
            <style>
                :host { all: initial; }
                .hover-box {
                    position: fixed;
                    pointer-events: none;
                    border: 2px solid #06b6d4;
                    background: rgba(6, 182, 212, 0.14);
                    border-radius: 4px;
                    z-index: 2147483645;
                    box-sizing: border-box;
                    display: none;
                }
                .hover-label {
                    position: fixed;
                    pointer-events: none;
                    background: #0f172a;
                    color: #22d3ee;
                    border: 1px solid #164e63;
                    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                    font-size: 11px;
                    padding: 2px 6px;
                    border-radius: 4px;
                    z-index: 2147483646;
                    display: none;
                    max-width: 340px;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .test-layer {
                    position: fixed;
                    inset: 0;
                    pointer-events: none;
                    z-index: 2147483644;
                }
                .test-match {
                    position: fixed;
                    border: 2px dashed #10b981;
                    background: rgba(16, 185, 129, 0.14);
                    border-radius: 4px;
                    box-sizing: border-box;
                }
                .panel {
                    position: fixed;
                    bottom: 20px;
                    right: 20px;
                    width: 380px;
                    max-width: calc(100vw - 32px);
                    max-height: calc(100vh - 40px);
                    overflow-y: auto;
                    background: rgba(11, 15, 23, 0.96);
                    backdrop-filter: blur(12px);
                    color: #e2e8f0;
                    border: 1px solid #334155;
                    border-radius: 12px;
                    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.65);
                    font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
                    font-size: 12px;
                    z-index: 2147483647;
                    padding: 12px;
                    box-sizing: border-box;
                }
                .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
                .header { padding-bottom: 8px; border-bottom: 1px solid #1e293b; margin-bottom: 10px; }
                .title { font-family: ui-monospace, monospace; font-weight: 700; font-size: 12px; letter-spacing: 0.06em; color: #22d3ee; }
                .provider { font-family: ui-monospace, monospace; font-size: 10px; color: #94a3b8; }
                .label { display: block; font-family: ui-monospace, monospace; font-size: 10px; text-transform: uppercase; color: #94a3b8; margin-bottom: 4px; }
                .desc { font-size: 11px; color: #94a3b8; margin: 4px 0 8px; line-height: 1.35; }
                select, textarea {
                    width: 100%;
                    box-sizing: border-box;
                    background: #020617;
                    color: #f1f5f9;
                    border: 1px solid #334155;
                    border-radius: 6px;
                    padding: 6px 8px;
                    font-family: ui-monospace, monospace;
                    font-size: 11px;
                }
                select:focus, textarea:focus { outline: none; border-color: #06b6d4; }
                textarea { min-height: 62px; resize: vertical; }
                .btn {
                    border: 1px solid #334155;
                    background: #1e293b;
                    color: #e2e8f0;
                    border-radius: 6px;
                    padding: 5px 9px;
                    font-family: ui-monospace, monospace;
                    font-size: 11px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .btn:hover { background: #334155; }
                .btn-primary { background: #06b6d4; color: #020617; border-color: #06b6d4; }
                .btn-primary:hover { background: #22d3ee; }
                .btn-active { background: rgba(6, 182, 212, 0.2); border-color: #06b6d4; color: #22d3ee; }
                .btn-danger { background: rgba(244, 63, 94, 0.14); border-color: rgba(244, 63, 94, 0.4); color: #fda4af; }
                .candidates { display: flex; flex-direction: column; gap: 5px; margin: 8px 0; }
                .cand-btn {
                    text-align: left;
                    background: #0f172a;
                    border: 1px solid #1e293b;
                    border-radius: 6px;
                    padding: 6px 8px;
                    color: #e2e8f0;
                    cursor: pointer;
                    display: flex;
                    flex-direction: column;
                    gap: 2px;
                }
                .cand-btn:hover { border-color: #06b6d4; }
                .cand-code { font-family: ui-monospace, monospace; font-size: 11px; color: #38bdf8; word-break: break-all; }
                .cand-meta { font-size: 10px; color: #94a3b8; display: flex; justify-content: space-between; }
                .status {
                    margin-top: 8px;
                    padding: 6px 8px;
                    border-radius: 6px;
                    font-size: 11px;
                    background: rgba(15, 23, 42, 0.9);
                    border: 1px solid #1e293b;
                    color: #cbd5e1;
                }
                .status.err { border-color: rgba(244, 63, 94, 0.5); color: #fda4af; background: rgba(136, 19, 55, 0.25); }
                .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
            </style>
            <div class="test-layer" id="testLayer"></div>
            <div class="hover-box" id="hoverBox"></div>
            <div class="hover-label" id="hoverLabel"></div>
            <div class="panel" id="panel"></div>
        `;

        document.documentElement.appendChild(container);
        this.rootEl = container;
        this.shadow = shadow;
        this.hoverBoxEl = shadow.getElementById('hoverBox') as HTMLDivElement;
        this.hoverLabelEl = shadow.getElementById('hoverLabel') as HTMLDivElement;
        this.testLayerEl = shadow.getElementById('testLayer') as HTMLDivElement;

        document.addEventListener('mousemove', this.handleMouseMove, true);
        document.addEventListener('click', this.handleClick, true);
        document.addEventListener('keydown', this.handleKeyDown, true);
    }

    private isOwnElement(target: EventTarget | null): boolean {
        if (!(target instanceof Node)) return false;
        if (this.rootEl && (target === this.rootEl || this.rootEl.contains(target))) {
            return true;
        }
        const hud = document.getElementById('contentAppStatus');
        if (hud && (target === hud || hud.contains(target))) {
            return true;
        }
        return false;
    }

    private handleMouseMove = (e: MouseEvent): void => {
        if (!this.picking || !this.hoverBoxEl || !this.hoverLabelEl) {
            if (this.hoverBoxEl) this.hoverBoxEl.style.display = 'none';
            if (this.hoverLabelEl) this.hoverLabelEl.style.display = 'none';
            return;
        }

        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (!el || this.isOwnElement(el)) {
            this.hoverBoxEl.style.display = 'none';
            this.hoverLabelEl.style.display = 'none';
            return;
        }

        const rect = el.getBoundingClientRect();
        this.hoverBoxEl.style.display = 'block';
        this.hoverBoxEl.style.left = `${rect.left}px`;
        this.hoverBoxEl.style.top = `${rect.top}px`;
        this.hoverBoxEl.style.width = `${rect.width}px`;
        this.hoverBoxEl.style.height = `${rect.height}px`;

        const tag = el.tagName.toLowerCase();
        const idPart = el.id ? `#${el.id}` : '';
        const testId = el.getAttribute('data-testid');
        const labelText = testId ? `${tag}[data-testid="${testId}"]` : `${tag}${idPart}`;

        this.hoverLabelEl.textContent = labelText;
        this.hoverLabelEl.style.display = 'block';
        this.hoverLabelEl.style.left = `${Math.max(8, Math.min(window.innerWidth - 260, rect.left))}px`;
        this.hoverLabelEl.style.top = `${Math.max(8, rect.top - 24)}px`;
    };

    private handleClick = (e: MouseEvent): void => {
        if (!this.picking) return;
        const target = e.target;
        if (this.isOwnElement(target)) return;

        const el = target instanceof Element ? target : document.elementFromPoint(e.clientX, e.clientY);
        if (!el || this.isOwnElement(el)) return;

        e.preventDefault();
        e.stopPropagation();

        this.picking = false;
        if (this.hoverBoxEl) this.hoverBoxEl.style.display = 'none';
        if (this.hoverLabelEl) this.hoverLabelEl.style.display = 'none';

        this.candidates = generateSelectorCandidates(el, document);
        const top = this.candidates[0];
        this.statusMessage = top
            ? `Captured <${el.tagName.toLowerCase()}>. Top candidate matched ${top.matchCount} element(s).`
            : `Captured <${el.tagName.toLowerCase()}>, but no candidate matched.`;
        this.statusError = !top;

        this.renderPanel(top ? top.selector : undefined);
        if (top) {
            this.renderTestHighlights(top.selector);
        }
    };

    private handleKeyDown = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') {
            this.close();
        }
    };

    private renderTestHighlights(value: SelectorValue): void {
        if (!this.testLayerEl) return;
        this.testLayerEl.innerHTML = '';

        const rules = normalizeSelectorList(value);
        const matched = new Set<Element>();
        for (const rule of rules) {
            try {
                document.querySelectorAll(rule).forEach((el) => matched.add(el));
            } catch {
                // ignore invalid syntax
            }
        }

        const fragments: string[] = [];
        Array.from(matched)
            .slice(0, 15)
            .forEach((el) => {
                const rect = el.getBoundingClientRect();
                fragments.push(
                    `<div class="test-match" style="left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;"></div>`
                );
            });
        this.testLayerEl.innerHTML = fragments.join('');
    }

    private renderPanel(draftOverride?: string): void {
        if (!this.shadow) return;
        const panel = this.shadow.getElementById('panel');
        if (!panel) return;

        const fields = SELECTOR_FIELD_META[this.host] || [];
        const currentMeta = fields.find((f) => f.key === this.selectedKey) || fields[0];
        const currentVal = this.resolvedSelectors[this.selectedKey];
        const defaultVal = DEFAULT_SELECTORS[this.host]?.[this.selectedKey];
        const textValue = draftOverride !== undefined ? draftOverride : formatSelectorInput(currentVal);

        const optionsHtml = fields
            .map((f) => {
                const res = testSingleSelector(this.resolvedSelectors[f.key] || '', document);
                const badge = res.matchCount > 0 ? `(${res.matchCount})` : '(0!)';
                const selectedAttr = f.key === this.selectedKey ? 'selected' : '';
                return `<option value="${escapeHtml(f.key)}" ${selectedAttr}>${escapeHtml(f.label)} [${escapeHtml(f.key)}] ${badge}</option>`;
            })
            .join('');

        const candidatesHtml =
            this.candidates.length > 0
                ? `<div class="candidates">
                    <span class="label">Suggested Candidates (click to use)</span>
                    ${this.candidates
                        .map(
                            (c, idx) => `
                            <button type="button" class="cand-btn" data-cand-idx="${idx}">
                                <span class="cand-code">${escapeHtml(c.selector)}</span>
                                <span class="cand-meta">
                                    <span>${escapeHtml(c.reason)}</span>
                                    <span>${c.matchCount} match${c.matchCount === 1 ? '' : 'es'}</span>
                                </span>
                            </button>`
                        )
                        .join('')}
                   </div>`
                : '';

        panel.innerHTML = `
            <div class="row header">
                <div>
                    <div class="title">SELECTOR INSPECTOR</div>
                    <div class="provider">${escapeHtml(PROVIDER_DISPLAY_NAMES[this.host] || this.host)}</div>
                </div>
                <div class="row">
                    <button type="button" id="togglePickBtn" class="btn ${this.picking ? 'btn-active' : ''}">
                        ${this.picking ? 'Picking...' : 'Pick Element'}
                    </button>
                    <button type="button" id="closePickerBtn" class="btn">Close</button>
                </div>
            </div>

            <div>
                <label class="label" for="fieldSelect">Target Field</label>
                <select id="fieldSelect">${optionsHtml}</select>
                <div class="desc">${escapeHtml(currentMeta?.description || '')}${
                    currentMeta?.multiple ? ' One selector per line (fallback order).' : ''
                }</div>
            </div>

            ${candidatesHtml}

            <div>
                <label class="label" for="selectorInput">CSS Selector${currentMeta?.multiple ? 's (one per line)' : ''}</label>
                <textarea id="selectorInput" spellcheck="false">${escapeHtml(textValue)}</textarea>
                ${
                    defaultVal
                        ? `<div class="desc">Default: <code>${escapeHtml(formatSelectorInput(defaultVal).replace(/\n/g, ' | '))}</code></div>`
                        : ''
                }
            </div>

            <div class="actions">
                <button type="button" id="testBtn" class="btn">Test Match</button>
                <button type="button" id="saveBtn" class="btn btn-primary">Save Selector</button>
                <button type="button" id="resetBtn" class="btn btn-danger">Reset Field</button>
            </div>

            ${
                this.statusMessage
                    ? `<div class="status ${this.statusError ? 'err' : ''}">${escapeHtml(this.statusMessage)}</div>`
                    : ''
            }
        `;

        const fieldSelect = this.shadow.getElementById('fieldSelect') as HTMLSelectElement | null;
        const selectorInput = this.shadow.getElementById('selectorInput') as HTMLTextAreaElement | null;

        fieldSelect?.addEventListener('change', () => {
            this.selectedKey = fieldSelect.value;
            this.candidates = [];
            this.statusMessage = '';
            this.statusError = false;
            if (this.testLayerEl) this.testLayerEl.innerHTML = '';
            this.renderPanel();
        });

        this.shadow.getElementById('togglePickBtn')?.addEventListener('click', () => {
            this.picking = !this.picking;
            this.statusMessage = this.picking
                ? 'Hover any element on the page and click to capture its selector.'
                : 'Picking paused.';
            this.statusError = false;
            this.renderPanel(selectorInput?.value);
        });

        this.shadow.getElementById('closePickerBtn')?.addEventListener('click', () => {
            this.close();
        });

        this.shadow.querySelectorAll<HTMLButtonElement>('[data-cand-idx]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const idx = Number(btn.dataset.candIdx);
                const cand = this.candidates[idx];
                if (!cand || !selectorInput) return;

                if (currentMeta?.multiple && selectorInput.value.trim()) {
                    const existing = selectorInput.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean);
                    if (!existing.includes(cand.selector)) {
                        selectorInput.value = [cand.selector, ...existing].join('\n');
                    }
                } else {
                    selectorInput.value = cand.selector;
                }
                this.renderTestHighlights(parseSelectorInput(selectorInput.value, Boolean(currentMeta?.multiple)));
            });
        });

        this.shadow.getElementById('testBtn')?.addEventListener('click', () => {
            if (!selectorInput) return;
            const parsed = parseSelectorInput(selectorInput.value, Boolean(currentMeta?.multiple));
            const res = testSingleSelector(parsed, document);
            if (!res.validSyntax) {
                this.statusMessage = `Invalid CSS: ${res.error}`;
                this.statusError = true;
            } else {
                this.statusMessage = `Matched ${res.matchCount} element(s)${
                    res.matchedRule ? ` via "${res.matchedRule}"` : ''
                }.`;
                this.statusError = res.matchCount === 0;
                this.renderTestHighlights(parsed);
            }
            this.renderPanel(selectorInput.value);
        });

        this.shadow.getElementById('saveBtn')?.addEventListener('click', async () => {
            if (!selectorInput) return;
            const parsed = parseSelectorInput(selectorInput.value, Boolean(currentMeta?.multiple));
            try {
                this.resolvedSelectors = await updateSingleSelector(this.host, this.selectedKey, parsed);
                const res = testSingleSelector(parsed, document);
                this.statusMessage = `Saved "${this.selectedKey}" (${res.matchCount} match${res.matchCount === 1 ? '' : 'es'}) — applied live!`;
                this.statusError = false;
                this.renderTestHighlights(parsed);
                this.renderPanel();
            } catch (err) {
                this.statusMessage = err instanceof Error ? err.message : 'Failed to save selector';
                this.statusError = true;
                this.renderPanel(selectorInput.value);
            }
        });

        this.shadow.getElementById('resetBtn')?.addEventListener('click', async () => {
            this.resolvedSelectors = await resetSelectorField(this.host, this.selectedKey);
            this.candidates = [];
            this.statusMessage = `Reset "${this.selectedKey}" to default.`;
            this.statusError = false;
            if (this.testLayerEl) this.testLayerEl.innerHTML = '';
            this.renderPanel();
        });
    }
}
