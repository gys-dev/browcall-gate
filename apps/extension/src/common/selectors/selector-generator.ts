import { Host } from '../interface';
import { normalizeSelectorList, SELECTOR_FIELD_META } from './defaults';
import { validateCssSelector } from './selector-store';
import {
    ProviderSelectorMap,
    SelectorCandidate,
    SelectorTestResult,
    SelectorValue,
} from './types';

const STABLE_ATTRS = [
    'data-testid',
    'data-message-author-role',
    'data-perf-row',
    'data-mat-icon-name',
    'data-state',
    'aria-label',
    'name',
    'placeholder',
] as const;

const VOLATILE_CLASS_PATTERNS = [
    /^(p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml)-/,
    /^(w|h|min-w|min-h|max-w|max-h)-/,
    /^(bg|text|border|ring|shadow|rounded|flex|grid|gap|items|justify|space)-/,
    /^(hover|focus|active|disabled|dark|sm|md|lg|xl|2xl):/,
    /^(relative|absolute|fixed|sticky|block|inline|inline-flex|hidden|overflow-|z-)/,
    /^(font-|leading-|tracking-|opacity-|transition|duration-)/,
    /^ng-star-inserted$/,
    /^ng-tns-/,
    /^_[a-zA-Z0-9]{5,}$/,
    /^[a-z]{1,2}-[a-zA-Z0-9]{5,}$/,
];

function cssEscape(value: string): string {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
        return CSS.escape(value);
    }
    return value.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, '\\$1');
}

function isStableId(id: string): boolean {
    if (!id) return false;
    if (/^:r[0-9a-z]+:$/i.test(id)) return false;
    if (/^(radix|headlessui|mui|mat)-/i.test(id)) return false;
    if (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id)) return false;
    if (id.length > 48) return false;
    return true;
}

function getSemanticClasses(el: Element): string[] {
    if (!el.classList || el.classList.length === 0) return [];
    return Array.from(el.classList).filter((cls) => {
        if (!cls || cls.length < 2) return false;
        return !VOLATILE_CLASS_PATTERNS.some((pattern) => pattern.test(cls));
    });
}

function countMatches(selector: string, root: Document): number {
    try {
        return root.querySelectorAll(selector).length;
    } catch {
        return 0;
    }
}

function getDirectElementCandidates(el: Element): Array<{ selector: string; reason: string; baseScore: number }> {
    const tag = el.tagName.toLowerCase();
    const candidates: Array<{ selector: string; reason: string; baseScore: number }> = [];

    for (const attr of STABLE_ATTRS) {
        const val = el.getAttribute(attr);
        if (!val || val.length > 120) continue;
        const escapedVal = val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const attrSelector = `[${attr}="${escapedVal}"]`;
        candidates.push({
            selector: attrSelector,
            reason: `Stable ${attr} attribute`,
            baseScore: attr === 'data-testid' || attr === 'data-message-author-role' ? 100 : 94,
        });
        candidates.push({
            selector: `${tag}${attrSelector}`,
            reason: `Tag + ${attr}`,
            baseScore: 92,
        });
    }

    if (el.id && isStableId(el.id)) {
        candidates.push({
            selector: `#${cssEscape(el.id)}`,
            reason: 'Stable element ID',
            baseScore: 96,
        });
    }

    const role = el.getAttribute('role');
    const contentEditable = el.getAttribute('contenteditable');
    if (role && contentEditable === 'true') {
        candidates.push({
            selector: `${tag}[role="${role}"][contenteditable="true"]`,
            reason: 'Editable ARIA textbox',
            baseScore: 90,
        });
    } else if (role) {
        candidates.push({
            selector: `${tag}[role="${role}"]`,
            reason: 'ARIA role',
            baseScore: 76,
        });
    }

    const semanticClasses = getSemanticClasses(el);
    if (tag.includes('-')) {
        if (semanticClasses.length > 0) {
            candidates.push({
                selector: `${tag}.${cssEscape(semanticClasses[0])}`,
                reason: 'Custom element + class',
                baseScore: 84,
            });
        }
        candidates.push({
            selector: tag,
            reason: 'Custom element tag',
            baseScore: 78,
        });
    } else if (semanticClasses.length > 0) {
        const classChain = semanticClasses.slice(0, 2).map((c) => `.${cssEscape(c)}`).join('');
        candidates.push({
            selector: classChain,
            reason: 'Semantic class',
            baseScore: 72,
        });
        candidates.push({
            selector: `${tag}${classChain}`,
            reason: 'Tag + semantic class',
            baseScore: 70,
        });
    }

    return candidates;
}

/**
 * Generate ranked CSS selector candidates for a clicked DOM element,
 * preferring stable semantic/test attributes over volatile utility classes.
 */
export function generateSelectorCandidates(
    el: Element,
    root: Document = document
): SelectorCandidate[] {
    const seen = new Set<string>();
    const results: SelectorCandidate[] = [];

    const addCandidate = (selector: string, reason: string, baseScore: number) => {
        const normalized = selector.trim();
        if (!normalized || seen.has(normalized)) return;
        const syntax = validateCssSelector(normalized);
        if (!syntax.valid) return;

        const matchCount = countMatches(normalized, root);
        if (matchCount === 0) return;

        seen.add(normalized);
        const uniquenessBonus = matchCount === 1 ? 12 : matchCount <= 3 ? 4 : -Math.min(20, matchCount);
        results.push({
            selector: normalized,
            reason,
            matchCount,
            score: baseScore + uniquenessBonus,
        });
    };

    for (const c of getDirectElementCandidates(el)) {
        addCandidate(c.selector, c.reason, c.baseScore);
    }

    // Walk up up to 3 ancestors to anchor child elements like `#prompt-textarea p`
    let parent = el.parentElement;
    let depth = 0;
    const childTag = el.tagName.toLowerCase();
    const childSemantic = getSemanticClasses(el);
    const childFragment = childSemantic.length > 0
        ? `.${cssEscape(childSemantic[0])}`
        : childTag;

    while (parent && depth < 3) {
        const parentCandidates = getDirectElementCandidates(parent).filter((c) => c.baseScore >= 80);
        for (const anchor of parentCandidates.slice(0, 2)) {
            addCandidate(`${anchor.selector} ${childFragment}`, `Anchored to ${anchor.reason}`, 82 - depth * 4);
            if (childFragment !== childTag) {
                addCandidate(`${anchor.selector} ${childTag}`, `Anchored tag under ${anchor.reason}`, 75 - depth * 4);
            }
        }
        parent = parent.parentElement;
        depth += 1;
    }

    // Last-resort tag selector if nothing else matched
    if (results.length === 0) {
        addCandidate(childTag, 'Tag name fallback', 30);
    }

    return results
        .sort((a, b) => b.score - a.score || a.selector.length - b.selector.length)
        .slice(0, 6);
}

/**
 * Evaluate a single SelectorValue (string or fallback array) against a DOM root.
 */
export function testSingleSelector(
    value: SelectorValue,
    root: Document | Element = document
): {
    matchCount: number;
    matchedRule?: string;
    validSyntax: boolean;
    error?: string;
    firstElement: Element | null;
} {
    const rules = normalizeSelectorList(value);
    if (rules.length === 0) {
        return {
            matchCount: 0,
            validSyntax: false,
            error: 'Empty selector',
            firstElement: null,
        };
    }

    let totalUnique = 0;
    let firstElement: Element | null = null;
    let matchedRule: string | undefined;
    const seen = new Set<Element>();

    for (const rule of rules) {
        const syntax = validateCssSelector(rule);
        if (!syntax.valid) {
            return {
                matchCount: 0,
                validSyntax: false,
                error: syntax.error,
                firstElement: null,
            };
        }

        const els = root.querySelectorAll(rule);
        if (els.length > 0 && !matchedRule) {
            matchedRule = rule;
            firstElement = els[0];
        }
        els.forEach((node) => {
            if (!seen.has(node)) {
                seen.add(node);
                totalUnique += 1;
            }
        });
    }

    return {
        matchCount: totalUnique,
        matchedRule,
        validSyntax: true,
        firstElement,
    };
}

/**
 * Test all configured selector fields for a provider against the active DOM.
 */
export function evaluateProviderSelectors(
    host: Host,
    selectors: ProviderSelectorMap,
    root: Document = document
): SelectorTestResult[] {
    const metaList = SELECTOR_FIELD_META[host] || [];
    return metaList.map((meta) => {
        const selector = selectors[meta.key] ?? '';
        const res = testSingleSelector(selector, root);
        const rawText = res.firstElement?.textContent?.trim().replace(/\s+/g, ' ') || '';
        const samplePreview = rawText.length > 60 ? `${rawText.slice(0, 60)}...` : rawText;

        return {
            key: meta.key,
            label: meta.label,
            selector,
            matchCount: res.matchCount,
            matchedRule: res.matchedRule,
            validSyntax: res.validSyntax,
            error: res.error,
            sampleTag: res.firstElement?.tagName.toLowerCase(),
            samplePreview: samplePreview || undefined,
        };
    });
}
