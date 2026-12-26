// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
    buildCompactReloadPrompt,
    buildCurrentTaskUpdatePrompt,
    buildDomCompactSummary,
    buildProjectInfoCompactionPrompt,
    detectChatGPTContextLimit,
    detectChatGPTGeneralError,
    extractChatGPTDomTurns,
} from '../chatgpt-detector';

describe('chatgpt-detector', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
    });

    it('detects the "Context window full" popup and locates its inline New chat button', () => {
        document.body.innerHTML = `
            <main>
                <div data-message-author-role="user">Hello</div>
                <div data-message-author-role="assistant">Hi there</div>
                <div class="rounded-2xl bg-token-main-surface-secondary p-4" id="popupCard">
                    <div>Context window full</div>
                    <div>Start a new chat with an automatic summary of this conversation, or upgrade to continue here with more context available in every chat.</div>
                    <button id="popupNewChatBtn">New chat</button>
                    <button>Claim offer</button>
                </div>
                <div role="textbox" contenteditable="true" id="prompt-textarea"></div>
            </main>
        `;

        const inputEl = document.getElementById('prompt-textarea');
        const result = detectChatGPTContextLimit(
            document,
            ['[data-testid="conversation-limit-banner"]', 'div[role="alert"]'],
            inputEl,
            null
        );

        expect(result.limitReached).toBe(true);
        expect(result.popupDetected).toBe(true);
        expect(result.popupNewChatButton?.id).toBe('popupNewChatBtn');
    });

    it('detects legacy maximum length alert banner', () => {
        document.body.innerHTML = `
            <div role="alert">The conversation has reached its maximum length. Please start a new chat.</div>
            <div role="textbox" contenteditable="true" id="prompt-textarea"></div>
        `;

        const result = detectChatGPTContextLimit(
            document,
            ['div[role="alert"]'],
            document.getElementById('prompt-textarea'),
            null
        );

        expect(result.limitReached).toBe(true);
        expect(result.popupDetected).toBe(false);
    });

    it('does not false-trigger when conversation message mentions context window full or on hourly rate limit', () => {
        document.body.innerHTML = `
            <div data-message-author-role="assistant">
                If you see "Context window full" in ChatGPT, switch to a new chat.
            </div>
            <div role="alert">You've reached your hourly usage cap. Too many requests in 1 hour.</div>
            <div role="textbox" contenteditable="true" id="prompt-textarea"></div>
        `;

        const result = detectChatGPTContextLimit(
            document,
            ['div[role="alert"]'],
            document.getElementById('prompt-textarea'),
            null
        );

        expect(result.limitReached).toBe(false);
        expect(result.popupDetected).toBe(false);
    });

    it('detects general delivery/generation errors outside message turns', () => {
        document.body.innerHTML = `
            <div role="alert">Something went wrong. Please try again.</div>
            <div data-message-author-role="assistant">Something went wrong in the story</div>
        `;
        const err = detectChatGPTGeneralError(document, ['div[role="alert"]']);
        expect(err.hasError).toBe(true);
    });

    it('extracts ordered DOM turns and builds compact & reload prompts', () => {
        document.body.innerHTML = `
            <div data-message-author-role="user">Build login flow</div>
            <div data-message-author-role="assistant">Created auth.ts</div>
            <div data-message-author-role="user">Add unit tests</div>
        `;

        const turns = extractChatGPTDomTurns(
            document,
            ['[data-message-author-role="user"]'],
            ['[data-message-author-role="assistant"]']
        );
        expect(turns).toEqual([
            { role: 'user', text: 'Build login flow' },
            { role: 'assistant', text: 'Created auth.ts' },
            { role: 'user', text: 'Add unit tests' },
        ]);

        const compact = buildDomCompactSummary(turns, 1000);
        expect(compact).toContain('[Previous Session Compact]');
        expect(compact).toContain('Build login flow');
        expect(compact).toContain('Add unit tests');

        const reloadPrompt = buildCompactReloadPrompt(compact, 'System: Be concise.');
        expect(reloadPrompt).toContain('[System Instructions]');
        expect(reloadPrompt).toContain('System: Be concise.');
        expect(reloadPrompt).toContain('[Previous Session Summary History — Reapplied]');
        expect(reloadPrompt).toContain('READY');
    });

    it('builds project_info & current_task compaction prompts and caps oversized reload text', () => {
        const projPrompt = buildProjectInfoCompactionPrompt(1500);
        expect(projPrompt).toContain('<project_info>');
        expect(projPrompt).toContain('1500');

        const taskPrompt = buildCurrentTaskUpdatePrompt(2000, 'Prior task: fixing auth', 3);
        expect(taskPrompt).toContain('<current_task>');
        expect(taskPrompt).toContain('last 3 turns');
        expect(taskPrompt).toContain('Prior task: fixing auth');

        const boundedReload = buildCompactReloadPrompt('H'.repeat(8000), 'S'.repeat(5000), {
            maxSystemChars: 600,
            maxHistoryChars: 1200,
        });
        expect(boundedReload.length).toBeLessThan(2100);

        const strippedReload = buildCompactReloadPrompt(
            '[Project Information]\nRepo',
            "You are Claude Code, Anthropic's official CLI for Claude.\nLarge CLI instructions..."
        );
        expect(strippedReload).not.toContain('You are Claude Code');
        expect(strippedReload).not.toContain('[System Instructions]');
        expect(strippedReload).toContain('[Project Information]');
    });
});
