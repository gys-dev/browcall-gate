// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { Host } from '../../interface';
import { DEFAULT_SELECTORS } from '../defaults';
import { captureDomInspection } from '../dom-inspector';

describe('dom-inspector', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
    });

    it('sanitizes scripts/svgs/overlays and summarizes interactive elements', () => {
        document.body.innerHTML = `
            <div id="contentAppStatus">HUD</div>
            <main>
                <script>window.secret = 1;</script>
                <div id="prompt-textarea" contenteditable="true" role="textbox"><p>Ask</p></div>
                <button id="composer-submit-button" aria-label="Send">
                    <svg viewBox="0 0 24 24"><path d="M0 0 L10 10" /></svg>
                    Send
                </button>
            </main>
        `;

        const snapshot = captureDomInspection(
            Host.ChatGPT,
            DEFAULT_SELECTORS[Host.ChatGPT],
            {},
            document
        );

        expect(snapshot.htmlExcerpt).not.toContain('window.secret');
        expect(snapshot.htmlExcerpt).not.toContain('contentAppStatus');
        expect(snapshot.htmlExcerpt).not.toContain('M0 0 L10 10');
        expect(snapshot.htmlExcerpt).toContain('id="prompt-textarea"');
        expect(snapshot.interactiveElements.some((el) => el.id === 'composer-submit-button')).toBe(true);
        expect(snapshot.health.find((h) => h.key === 'composingBtn')?.matchCount).toBe(1);
    });

    it('supports scoped CSS HTML excerpt and candidate testing', () => {
        document.body.innerHTML = `
            <main>
                <div class="sidebar">Ignored</div>
                <div data-message-author-role="assistant" class="answer">Hello from AI</div>
            </main>
        `;

        const snapshot = captureDomInspection(
            Host.ChatGPT,
            DEFAULT_SELECTORS[Host.ChatGPT],
            {
                selector: '[data-message-author-role="assistant"]',
                candidateSelector: '.answer',
                includeInteractive: false,
            },
            document
        );

        expect(snapshot.scopeMatchCount).toBe(1);
        expect(snapshot.htmlExcerpt).toContain('Hello from AI');
        expect(snapshot.htmlExcerpt).not.toContain('Ignored');
        expect(snapshot.interactiveElements).toEqual([]);
        expect(snapshot.candidateTest?.matchCount).toBe(1);
        expect(snapshot.candidateTest?.samplePreview).toBe('Hello from AI');
    });
});
