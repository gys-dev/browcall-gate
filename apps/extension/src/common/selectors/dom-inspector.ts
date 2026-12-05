import { Host } from '../interface';
import {
    evaluateProviderSelectors,
    generateSelectorCandidates,
    testSingleSelector,
} from './selector-generator';
import { validateCssSelector } from './selector-store';
import { ProviderSelectorMap, SelectorTestResult, SelectorValue } from './types';

export interface InteractiveElementInfo {
    tag: string;
    id?: string;
    testId?: string;
    ariaLabel?: string;
    role?: string;
    contentEditable?: string;
    classes: string[];
    textPreview?: string;
    suggestedSelector?: string;
}

export interface DomInspectionOptions {
    selector?: string;
    maxHtmlLength?: number;
    includeInteractive?: boolean;
    candidateSelector?: SelectorValue;
}

export interface DomInspectionSnapshot {
    url: string;
    title: string;
    host: Host;
    selectors: ProviderSelectorMap;
    health: SelectorTestResult[];
    interactiveElements: InteractiveElementInfo[];
    htmlExcerpt: string;
    htmlTruncated: boolean;
    scopedSelector?: string;
    scopeMatchCount?: number;
    scopeError?: string;
    candidateTest?: {
        selector: SelectorValue;
        matchCount: number;
        matchedRule?: string;
        validSyntax: boolean;
        error?: string;
        sampleTag?: string;
        samplePreview?: string;
    };
}

const EXCLUDED_ROOT_IDS = new Set([
    'contentAppStatus',
    'browcall-selector-picker',
    'browcall-selector-flash',
]);

const INTERACTIVE_QUERY = [
    'textarea',
    'input',
    'button',
    '[contenteditable="true"]',
    '[role="textbox"]',
    '[role="status"]',
    '[data-testid]',
    '[data-message-author-role]',
    '[data-perf-row]',
    '[data-mat-icon-name]',
    'message-content',
    'gem-icon-button',
].join(', ');

function isInsideExcludedRoot(el: Element): boolean {
    let curr: Element | null = el;
    while (curr) {
        if (curr.id && EXCLUDED_ROOT_IDS.has(curr.id)) {
            return true;
        }
        curr = curr.parentElement;
    }
    return false;
}

function sanitizeNodeClone(root: Element): Element {
    const clone = root.cloneNode(true) as Element;

    // Strip Browcall overlays and non-structural noise
    clone
        .querySelectorAll(
            '#contentAppStatus, #browcall-selector-picker, #browcall-selector-flash, script, style, noscript, link, template'
        )
        .forEach((node) => node.remove());

    // Keep <svg> outer attributes (helpful for stop/send icons) while dropping heavy path data
    clone.querySelectorAll('svg').forEach((svg) => {
        svg.innerHTML = '';
    });

    const walk = [clone, ...Array.from(clone.querySelectorAll('*'))];
    for (const el of walk) {
        for (const attr of Array.from(el.attributes)) {
            const val = attr.value || '';
            if (val.startsWith('data:')) {
                el.setAttribute(attr.name, 'data:...');
            } else if (attr.name === 'style' && val.length > 100) {
                el.setAttribute(attr.name, `${val.slice(0, 100)}...`);
            } else if (val.length > 200) {
                el.setAttribute(attr.name, `${val.slice(0, 200)}...`);
            }
        }
    }

    return clone;
}

function serializeCompactHtml(
    root: Document,
    scopedSelector?: string,
    maxLength = 12000
): { htmlExcerpt: string; truncated: boolean; scopeMatchCount?: number; scopeError?: string } {
    const clampedMax = Math.max(500, Math.min(50000, maxLength));

    let rawHtml = '';
    let scopeMatchCount: number | undefined;

    if (scopedSelector && scopedSelector.trim()) {
        const validation = validateCssSelector(scopedSelector);
        if (!validation.valid) {
            return {
                htmlExcerpt: '',
                truncated: false,
                scopeMatchCount: 0,
                scopeError: validation.error || 'Invalid CSS selector',
            };
        }
        const matched = Array.from(root.querySelectorAll(scopedSelector)).filter(
            (el) => !isInsideExcludedRoot(el)
        );
        scopeMatchCount = matched.length;
        rawHtml = matched
            .slice(0, 3)
            .map((el) => sanitizeNodeClone(el).outerHTML)
            .join('\n<!-- match separator -->\n');
    } else {
        const container = root.querySelector('main') || root.body || root.documentElement;
        if (container) {
            rawHtml = sanitizeNodeClone(container).outerHTML;
        }
    }

    const compact = rawHtml.replace(/\s{2,}/g, ' ').trim();
    if (compact.length <= clampedMax) {
        return {
            htmlExcerpt: compact,
            truncated: false,
            scopeMatchCount,
        };
    }

    return {
        htmlExcerpt: `${compact.slice(0, clampedMax)}\n<!-- truncated (${compact.length} total chars) -->`,
        truncated: true,
        scopeMatchCount,
    };
}

function collectInteractiveElements(root: Document, limit = 60): InteractiveElementInfo[] {
    const els = Array.from(root.querySelectorAll(INTERACTIVE_QUERY));
    const items: InteractiveElementInfo[] = [];

    for (const el of els) {
        if (items.length >= limit) break;
        if (isInsideExcludedRoot(el)) continue;

        const candidates = generateSelectorCandidates(el, root);
        const text = el.textContent?.trim().replace(/\s+/g, ' ') || '';
        items.push({
            tag: el.tagName.toLowerCase(),
            id: el.id || undefined,
            testId: el.getAttribute('data-testid') || undefined,
            ariaLabel: el.getAttribute('aria-label') || undefined,
            role: el.getAttribute('role') || undefined,
            contentEditable: el.getAttribute('contenteditable') || undefined,
            classes: Array.from(el.classList).slice(0, 8),
            textPreview: text ? (text.length > 60 ? `${text.slice(0, 60)}...` : text) : undefined,
            suggestedSelector: candidates[0]?.selector,
        });
    }

    return items;
}

export function captureDomInspection(
    host: Host,
    selectors: ProviderSelectorMap,
    options: DomInspectionOptions = {},
    root: Document = document
): DomInspectionSnapshot {
    const health = evaluateProviderSelectors(host, selectors, root);
    const interactiveElements =
        options.includeInteractive === false ? [] : collectInteractiveElements(root);
    const html = serializeCompactHtml(
        root,
        options.selector,
        options.maxHtmlLength ?? 12000
    );

    let candidateTest: DomInspectionSnapshot['candidateTest'];
    if (options.candidateSelector !== undefined) {
        const res = testSingleSelector(options.candidateSelector, root);
        const rawText = res.firstElement?.textContent?.trim().replace(/\s+/g, ' ') || '';
        candidateTest = {
            selector: options.candidateSelector,
            matchCount: res.matchCount,
            matchedRule: res.matchedRule,
            validSyntax: res.validSyntax,
            error: res.error,
            sampleTag: res.firstElement?.tagName.toLowerCase(),
            samplePreview: rawText
                ? rawText.length > 60
                    ? `${rawText.slice(0, 60)}...`
                    : rawText
                : undefined,
        };
    }

    return {
        url: typeof window !== 'undefined' ? window.location.href : '',
        title: root.title || '',
        host,
        selectors,
        health,
        interactiveElements,
        htmlExcerpt: html.htmlExcerpt,
        htmlTruncated: html.truncated,
        scopedSelector: options.selector,
        scopeMatchCount: html.scopeMatchCount,
        scopeError: html.scopeError,
        candidateTest,
    };
}
