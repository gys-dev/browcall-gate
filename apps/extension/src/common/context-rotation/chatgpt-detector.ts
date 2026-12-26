import { truncateToCharBudget } from './summary-history';

export interface DomTurn {
    role: 'user' | 'assistant';
    text: string;
}

export interface ContextLimitDetectionResult {
    limitReached: boolean;
    popupDetected: boolean;
    reason?: string;
    isComposerLocked: boolean;
    popupNewChatButton?: HTMLElement | null;
}

const POPUP_CONTEXT_FULL_PATTERNS: RegExp[] = [
    /context\s+window\s+full/i,
    /start\s+a\s+new\s+chat\s+with\s+an\s+automatic\s+summary/i,
];

const CONTEXT_LIMIT_TEXT_PATTERNS: RegExp[] = [
    ...POPUP_CONTEXT_FULL_PATTERNS,
    /reached\s+(the\s+)?maximum\s+length\s+(for\s+this\s+)?conversation/i,
    /conversation\s+(has\s+reached|is\s+too\s+long|exceeded)/i,
    /this\s+conversation\s+is\s+too\s+long/i,
    /context\s*(length|window|limit)\s*(exceeded|reached|full)/i,
    /maximum\s+context\s+length/i,
];

const RATE_LIMIT_ONLY_PATTERNS: RegExp[] = [
    /too\s+many\s+requests\s+in\s+1\s+hour/i,
    /you['’]?ve\s+reached\s+(your\s+)?(hourly|daily|current)\s+(usage\s+)?(cap|limit)/i,
];

const GENERAL_ERROR_PATTERNS: RegExp[] = [
    /something\s+went\s+wrong/i,
    /there\s+was\s+an\s+error\s+generating\s+a\s+response/i,
    /error\s+in\s+body\s+stream/i,
    /network\s+error/i,
    /unable\s+to\s+load\s+conversation/i,
];

function isElementVisible(el: Element | null): boolean {
    if (!el || !(el instanceof HTMLElement)) return Boolean(el);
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
        if (rect.width === 0 && rect.height === 0) return false;
    }
    return true;
}

function isIgnoredScope(el: Element): boolean {
    return Boolean(
        el.closest('#contentAppStatus') ||
        el.closest('#browcall-selector-picker') ||
        el.closest('#browcall-selector-flash') ||
        el.closest('[data-message-author-role]') ||
        el.closest('#prompt-textarea') ||
        el.closest('[role="textbox"]') ||
        el.closest('nav') ||
        el.closest('aside')
    );
}

function findInlineNewChatButton(container: Element): HTMLElement | null {
    const buttons = Array.from(container.querySelectorAll<HTMLElement>('button, a'));
    for (const btn of buttons) {
        const label = (btn.textContent || btn.getAttribute('aria-label') || '').trim();
        if (/^new\s+chat$/i.test(label) || /new\s+chat/i.test(label)) {
            return btn;
        }
    }
    return null;
}

function matchesAnyPattern(text: string, patterns: RegExp[]): RegExp | undefined {
    return patterns.find((re) => re.test(text));
}

export function isComposerElementLocked(
    inputEl: Element | null,
    sendBtn: Element | null
): boolean {
    if (!inputEl) return true;
    if (inputEl instanceof HTMLTextAreaElement || inputEl instanceof HTMLInputElement) {
        if (inputEl.disabled || inputEl.readOnly) return true;
    } else if (inputEl instanceof HTMLElement) {
        if (inputEl.getAttribute('aria-disabled') === 'true') return true;
        const ce = inputEl.getAttribute('contenteditable');
        if (ce === 'false') return true;
    }
    if (sendBtn instanceof HTMLButtonElement && sendBtn.disabled && !inputEl.textContent?.trim()) {
        return false;
    }
    return false;
}

/**
 * Inspects ChatGPT's DOM for the "Context window full" popup, legacy max-length banners,
 * and disabled/locked composer states while avoiding false positives from conversation turns
 * or account hourly rate-limit banners.
 */
export function detectChatGPTContextLimit(
    doc: Document,
    bannerSelectors: string[],
    inputEl: Element | null,
    sendBtn: Element | null
): ContextLimitDetectionResult {
    const isComposerLocked = isComposerElementLocked(inputEl, sendBtn);
    const seen = new Set<Element>();
    const candidates: Element[] = [];

    for (const sel of bannerSelectors) {
        if (!sel) continue;
        try {
            doc.querySelectorAll(sel).forEach((el) => {
                if (!seen.has(el)) {
                    seen.add(el);
                    candidates.push(el);
                }
            });
        } catch {
            // ignore invalid custom selector
        }
    }

    const genericCandidates = doc.querySelectorAll(
        '[role="alert"], [role="dialog"], [role="status"], section, aside, div'
    );
    for (const el of Array.from(genericCandidates)) {
        if (seen.has(el) || isIgnoredScope(el) || !isElementVisible(el)) continue;
        const text = (el.textContent || '').trim();
        if (text.length < 15 || text.length > 600) continue;
        if (matchesAnyPattern(text, POPUP_CONTEXT_FULL_PATTERNS)) {
            seen.add(el);
            candidates.push(el);
        }
    }

    const matchingElements: Array<{ el: Element; text: string; isPopup: boolean }> = [];
    for (const el of candidates) {
        if (isIgnoredScope(el) || !isElementVisible(el)) continue;
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!text || text.length > 900) continue;

        const isPopup = Boolean(matchesAnyPattern(text, POPUP_CONTEXT_FULL_PATTERNS));
        const isContextLimit = isPopup || Boolean(matchesAnyPattern(text, CONTEXT_LIMIT_TEXT_PATTERNS));
        if (!isContextLimit) continue;

        if (!isPopup && matchesAnyPattern(text, RATE_LIMIT_ONLY_PATTERNS)) {
            continue;
        }
        matchingElements.push({ el, text, isPopup });
    }

    if (matchingElements.length > 0) {
        const withButton = matchingElements.filter((m) => Boolean(findInlineNewChatButton(m.el)));
        const pool = withButton.length > 0 ? withButton : matchingElements;
        const chosen =
            pool.find(
                (candidate) =>
                    !pool.some(
                        (other) => other.el !== candidate.el && candidate.el.contains(other.el)
                    )
            ) || pool[0];

        const popupNewChatButton = findInlineNewChatButton(chosen.el);
        return {
            limitReached: true,
            popupDetected: matchingElements.some((m) => m.isPopup),
            reason: chosen.text.slice(0, 180),
            isComposerLocked,
            popupNewChatButton,
        };
    }

    return {
        limitReached: false,
        popupDetected: false,
        isComposerLocked,
        popupNewChatButton: null,
    };
}

/**
 * Detects explicit non-limit delivery/generation errors shown outside message turns
 * (used to detect when a prompt failed to reach ChatGPT).
 */
export function detectChatGPTGeneralError(
    doc: Document,
    bannerSelectors: string[]
): { hasError: boolean; reason?: string } {
    const selectors = Array.from(
        new Set([...bannerSelectors, '[role="alert"]', '.text-token-text-error'])
    );
    for (const sel of selectors) {
        if (!sel) continue;
        try {
            const els = Array.from(doc.querySelectorAll(sel));
            for (const el of els) {
                if (isIgnoredScope(el) || !isElementVisible(el)) continue;
                const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
                if (!text || text.length > 500) continue;
                if (matchesAnyPattern(text, GENERAL_ERROR_PATTERNS)) {
                    return { hasError: true, reason: text.slice(0, 180) };
                }
            }
        } catch {
            // ignore invalid custom selector
        }
    }
    return { hasError: false };
}

function safeQueryAll(doc: Document, selectors: string[]): Element[] {
    for (const sel of selectors) {
        if (!sel) continue;
        try {
            const list = Array.from(doc.querySelectorAll(sel));
            if (list.length > 0) return list;
        } catch {
            // ignore invalid selector
        }
    }
    return [];
}

/**
 * Extracts ordered user & assistant turns currently rendered in ChatGPT's DOM
 * (used only as a fallback if extension summary history is empty).
 */
export function extractChatGPTDomTurns(
    doc: Document,
    userSelectors: string[],
    assistantSelectors: string[]
): DomTurn[] {
    const tagged: Array<{ el: Element; role: 'user' | 'assistant' }> = [];
    const seen = new Set<Element>();

    for (const el of safeQueryAll(doc, userSelectors)) {
        if (!seen.has(el)) {
            seen.add(el);
            tagged.push({ el, role: 'user' });
        }
    }
    for (const el of safeQueryAll(doc, assistantSelectors)) {
        if (!seen.has(el)) {
            seen.add(el);
            tagged.push({ el, role: 'assistant' });
        }
    }

    tagged.sort((a, b) => {
        if (a.el === b.el) return 0;
        const pos = a.el.compareDocumentPosition(b.el);
        if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
        return 0;
    });

    return tagged
        .map(({ el, role }) => ({
            role,
            text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
        }))
        .filter((t) => t.text.length > 0);
}

export function buildDomCompactSummary(turns: DomTurn[], targetChars = 2500): string {
    if (turns.length === 0) return '';
    const budget = Math.max(600, targetChars);
    const header = '[Previous Session Compact]';
    const parts: string[] = [header];
    let remaining = budget - header.length - 4;

    const firstUser = turns.find((t) => t.role === 'user');
    let startIdx = 0;
    if (firstUser && turns.length > 2) {
        const goal = `Initial Goal:\n${firstUser.text.slice(0, 400)}`;
        parts.push(goal);
        remaining -= goal.length + 2;
        startIdx = turns.indexOf(firstUser) + 1;
    }

    const recent: string[] = [];
    for (let i = turns.length - 1; i >= startIdx; i--) {
        const t = turns[i];
        const sliceLimit = Math.min(800, Math.max(160, Math.floor(remaining * 0.55)));
        const snippet =
            t.text.length > sliceLimit ? `${t.text.slice(0, sliceLimit - 3)}...` : t.text;
        const line = `${t.role === 'user' ? 'User' : 'Assistant'}: ${snippet}`;
        if (line.length + 2 <= remaining) {
            recent.unshift(line);
            remaining -= line.length + 2;
        } else {
            break;
        }
    }

    if (recent.length > 0) {
        parts.push(`Recent Context:\n${recent.join('\n')}`);
    }
    return parts.join('\n\n').slice(0, budget);
}

export function buildProjectInfoCompactionPrompt(
    maxChars = 1_500,
    existingProjectInfo?: string,
    options: { noTruncate?: boolean } = {}
): string {
    const noTruncate = Boolean(options.noTruncate);
    const lines = [
        'Extract and preserve the durable Project Information from our conversation so far.',
        noTruncate
            ? 'Output ONLY inside <project_info>...</project_info> tags. Preserve the complete project overview, plan, architecture, and details without skipping or truncating important information.'
            : `Output ONLY inside <project_info>...</project_info> tags, strictly under ${maxChars} characters.`,
        'Include: (1) repository/app purpose & structure, (2) tech stack, build/test commands, and (3) key files, modules, active plan context, and architectural constraints.',
        'Do NOT include greetings or extra commentary outside the tags.',
    ];
    const prior = (existingProjectInfo || '').trim();
    if (prior) {
        const formattedPrior = noTruncate ? prior : truncateToCharBudget(prior, Math.min(maxChars, 900));
        lines.push(`Existing Project Info to refine/merge:\n${formattedPrior}`);
    }
    return lines.join('\n');
}

export function buildCurrentTaskUpdatePrompt(
    maxChars = 2_000,
    existingCurrentTask?: string,
    batchTurns = 3,
    options: { noTruncate?: boolean } = {}
): string {
    const noTruncate = Boolean(options.noTruncate);
    const lines = [
        `Update our Current Task & Plan checkpoint using the last ${batchTurns} turns (including any tool outputs or decisions).`,
        noTruncate
            ? 'Output ONLY inside <current_task>...</current_task> tags. Preserve the full active plan, all steps/statuses, exact file paths/symbols, open errors, and next steps without skipping or truncating plan items.'
            : `Output ONLY inside <current_task>...</current_task> tags, strictly under ${maxChars} characters.`,
        'Include: (1) active task goal & full plan, (2) completed steps & exact file paths/symbols changed, (3) open errors or blockers, and (4) immediate next step.',
        noTruncate
            ? 'Do not add greetings or extra commentary outside the tags.'
            : 'Prune obsolete intermediate steps so this stays concise. Do not add greetings or extra commentary.',
    ];
    const prior = (existingCurrentTask || '').trim();
    if (prior) {
        const formattedPrior = noTruncate ? prior : truncateToCharBudget(prior, Math.min(maxChars, 1_200));
        lines.push(`Previous Current Task state to update/merge:\n${formattedPrior}`);
    }
    return lines.join('\n');
}

export function buildInTabCompactionPrompt(targetChars = 2000): string {
    return [
        'Summarize our recent conversations/turns (including any tool outputs or decisions) so we can keep an accurate, compact checkpoint.',
        `Output ONLY inside <session_compact>...</session_compact> tags, strictly under ${targetChars} characters.`,
        'Include: (1) primary goal, (2) key decisions & constraints, (3) exact file paths, symbols, commands, or APIs discussed, and (4) current status & immediate next step.',
        'Do not add greetings or extra commentary.',
    ].join('\n');
}

export interface CompactReloadPromptOptions {
    maxSystemChars?: number;
    maxHistoryChars?: number;
    noTruncate?: boolean;
}

const AGENT_INIT_SYSTEM_PATTERNS: RegExp[] = [
    /you are claude code,?\s+anthropic['’]?s official cli for claude/i,
];
const SYSTEM_REMINDER_BLOCK_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;
const ANTHROPIC_BILLING_HEADER_RE = /^x-anthropic-billing-header:[^\r\n]*\r?\n?/gim;

function stripAgentInitSystemPrompt(rawSystem: string): string {
    const trimmed = (rawSystem || '')
        .replace(SYSTEM_REMINDER_BLOCK_RE, '')
        .replace(ANTHROPIC_BILLING_HEADER_RE, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (!trimmed) return '';
    if (!AGENT_INIT_SYSTEM_PATTERNS.some((re) => re.test(trimmed))) {
        return trimmed;
    }
    const markerIdx = trimmed.search(/\[Browcall (?:Tool Protocol|Agent Harness)\]/i);
    return markerIdx >= 0 ? trimmed.slice(markerIdx).trim() : '';
}

export function buildCompactReloadPrompt(
    historySummary: string,
    systemPrompt?: string,
    options: CompactReloadPromptOptions = {}
): string {
    const noTruncate = Boolean(options.noTruncate);
    const maxSystemChars = options.maxSystemChars ?? 1_200;
    const maxHistoryChars = options.maxHistoryChars ?? 3_800;
    const sections: string[] = [];
    const cleanedSystem = systemPrompt ? stripAgentInitSystemPrompt(systemPrompt) : '';
    if (cleanedSystem && (noTruncate || maxSystemChars > 0)) {
        const systemOut =
            noTruncate || maxSystemChars <= 0
                ? cleanedSystem
                : truncateToCharBudget(cleanedSystem, maxSystemChars);
        sections.push(`[System Instructions]\n${systemOut}`);
    }
    if (historySummary && historySummary.trim() && (noTruncate || maxHistoryChars > 0)) {
        const trimmedHistory = historySummary.trim();
        const historyOut = noTruncate
            ? trimmedHistory
            : truncateToCharBudget(trimmedHistory, maxHistoryChars);
        sections.push(`[Previous Session Summary History — Reapplied]\n${historyOut}`);
    }
    sections.push(
        'Load this summary history as active context for upcoming messages in this new chat. Reply only with READY to confirm.'
    );
    return sections.join('\n\n');
}
