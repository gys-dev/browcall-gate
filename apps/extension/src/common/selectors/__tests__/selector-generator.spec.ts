// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { Host } from '../../interface';
import { DEFAULT_SELECTORS } from '../defaults';
import {
    evaluateProviderSelectors,
    generateSelectorCandidates,
    testSingleSelector,
} from '../selector-generator';

describe('selector-generator', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
    });

    it('prioritizes stable data-testid over volatile Tailwind utility classes', () => {
        document.body.innerHTML = `
            <div id="app">
                <button class="px-4 py-2 bg-slate-900 rounded-md hover:bg-slate-800" data-testid="send-button">
                    Send
                </button>
            </div>
        `;

        const btn = document.querySelector('button')!;
        const candidates = generateSelectorCandidates(btn, document);

        expect(candidates.length).toBeGreaterThan(0);
        expect(candidates[0].selector).toBe('[data-testid="send-button"]');
        expect(candidates[0].matchCount).toBe(1);
    });

    it('generates anchored selectors for nested child nodes without own attributes', () => {
        document.body.innerHTML = `
            <div id="prompt-textarea" contenteditable="true">
                <p>Hello world</p>
            </div>
        `;

        const p = document.querySelector('p')!;
        const candidates = generateSelectorCandidates(p, document);

        expect(candidates.some((c) => c.selector === '#prompt-textarea p' && c.matchCount === 1)).toBe(true);
    });

    it('tests single and fallback-array selectors accurately', () => {
        document.body.innerHTML = `
            <button aria-label="Send message">Send</button>
        `;

        const res = testSingleSelector(DEFAULT_SELECTORS[Host.Claude].submitButton, document);
        expect(res.validSyntax).toBe(true);
        expect(res.matchCount).toBe(1);
        expect(res.matchedRule).toBe('button[aria-label="Send message"]');
    });

    it('evaluates provider selectors and flags invalid syntax safely', () => {
        document.body.innerHTML = `
            <div id="prompt-textarea"><p>Hi</p></div>
            <button id="composer-submit-button">Go</button>
        `;

        const results = evaluateProviderSelectors(
            Host.ChatGPT,
            {
                ...DEFAULT_SELECTORS[Host.ChatGPT],
                response: 'div[invalid==',
            },
            document
        );

        const responseRes = results.find((r) => r.key === 'response');
        const inputPRes = results.find((r) => r.key === 'inputP');

        expect(responseRes?.validSyntax).toBe(false);
        expect(responseRes?.matchCount).toBe(0);
        expect(inputPRes?.validSyntax).toBe(true);
        expect(inputPRes?.matchCount).toBe(1);
    });
});
