// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommuteEvent, ConnectWindowEnum } from 'interfaces';
import { OpenAIContentApp } from '../openai';
import {
    appendSummaryHistoryEntry,
    DEFAULT_CONTEXT_ROTATION_CONFIG,
    getSummaryHistory,
    getSummarySlots,
    SUMMARY_HISTORY_BY_TAB_STORAGE_KEY,
    upsertSummarySlot,
} from '../../../common/context-rotation';

describe('OpenAIContentApp 3-turn two-slot summary loop & in-tab switch', () => {
    let runtimeMessages: any[];
    let wsSent: any[];
    let mockWs: any;
    let storageData: Record<string, unknown>;

    beforeEach(() => {
        document.head.innerHTML = '';
        document.body.innerHTML = '';
        runtimeMessages = [];
        wsSent = [];
        storageData = {};

        const listeners = new Map<string, Set<(ev: any) => void>>();
        mockWs = {
            readyState: 1,
            addEventListener: vi.fn((type: string, cb: (ev: any) => void) => {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type)!.add(cb);
            }),
            removeEventListener: vi.fn((type: string, cb: (ev: any) => void) => {
                listeners.get(type)?.delete(cb);
            }),
            send: vi.fn((raw: string) => {
                const parsed = JSON.parse(raw);
                wsSent.push(parsed);

                if (parsed.type === CommuteEvent.ContextCompactRequest) {
                    const resp = {
                        type: CommuteEvent.ContextCompactResponse,
                        data: {
                            requestId: parsed.data.requestId,
                            ok: true,
                            compactSummary: 'Backend fallback summary',
                            systemPrompt: 'System prompt',
                        },
                    };
                    listeners.get('message')?.forEach((cb) => cb({ data: JSON.stringify(resp) }));
                } else if (parsed.type === CommuteEvent.ContextReset) {
                    const resp = {
                        type: CommuteEvent.ContextResetResponse,
                        data: {
                            requestId: parsed.data.requestId,
                            ok: true,
                            rotationCount: 1,
                            lastRotatedAt: '2026-12-06T15:00:00.000Z',
                        },
                    };
                    listeners.get('message')?.forEach((cb) => cb({ data: JSON.stringify(resp) }));
                } else if (parsed.type === CommuteEvent.TabSwitchPrepare) {
                    const resp = {
                        type: CommuteEvent.TabSwitchPrepareResponse,
                        data: {
                            requestId: parsed.data.requestId,
                            ok: true,
                            switchId: parsed.data.switchId,
                            parkedCount: 1,
                        },
                    };
                    listeners.get('message')?.forEach((cb) => cb({ data: JSON.stringify(resp) }));
                }
            }),
        };

        (globalThis as any).chrome = {
            runtime: {
                getURL: vi.fn((p: string) => `chrome-extension://test/${p}`),
                sendMessage: vi.fn(async (msg: any) => {
                    runtimeMessages.push(msg);
                    if (msg.source === ConnectWindowEnum.GetTabId) return 42;
                    if (msg.source === ConnectWindowEnum.GetSession) {
                        return { tabId: 42, apiPort: 8766, socketPort: 8765 };
                    }
                    if (msg.source === ConnectWindowEnum.PollingSession) return true;
                    if (msg.source === ConnectWindowEnum.SwitchToNewChatTab) {
                        return { ok: true, newTabId: 99 };
                    }
                    return { ok: true };
                }),
            },
            storage: {
                local: {
                    get: vi.fn(async (key: string) => ({ [key]: storageData[key] })),
                    set: vi.fn(async (items: Record<string, unknown>) => {
                        Object.assign(storageData, items);
                    }),
                },
                onChanged: {
                    addListener: vi.fn(),
                    removeListener: vi.fn(),
                },
            },
        };
    });

    function mountChatDom(withPopup: boolean) {
        document.body.innerHTML = `
            <nav><a data-testid="create-new-chat-button" id="sidebarNewChat">New chat</a></nav>
            <main>
                <div data-message-author-role="user">Initial prompt</div>
                <div data-chatgpt-assistant-response>Initial reply</div>
                ${
                    withPopup
                        ? `<div id="limitPopup">
                               <span>Context window full</span>
                               <span>Start a new chat with an automatic summary of this conversation</span>
                               <button id="bannerNewChat">New chat</button>
                           </div>`
                        : ''
                }
                <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="prompt-textarea"></div>
                <button type="submit" aria-label="Send" id="sendBtn">Send</button>
            </main>
        `;
    }

    function wireBlankChatReply() {
        document.body.innerHTML = `
            <main>
                <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="prompt-textarea"></div>
                <button type="submit" aria-label="Send" id="sendBtn">Send</button>
            </main>
        `;
        document.getElementById('sendBtn')!.addEventListener('click', () => {
            const main = document.querySelector('main')!;
            const reply = document.createElement('div');
            reply.setAttribute('data-chatgpt-assistant-response', '');
            reply.innerHTML = 'READY<div class="turn-action-controls"><button aria-label="Copy"></button></div>';
            main.appendChild(reply);
        });
    }

    it('runs 3-turn in-chat summary loop: edits project_info first, then updates current_task in-place without switching tabs', async () => {
        mountChatDom(false);

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).rotationConfig = {
            ...DEFAULT_CONTEXT_ROTATION_CONFIG,
            summaryIntervalTurns: 3,
        };

        let sidebarClicked = false;
        document.getElementById('sidebarNewChat')!.addEventListener('click', () => {
            sidebarClicked = true;
        });

        let summaryCallCount = 0;
        const submittedPrompts: string[] = [];
        document.getElementById('sendBtn')!.addEventListener('click', () => {
            summaryCallCount += 1;
            const text = document.getElementById('prompt-textarea')!.textContent || '';
            submittedPrompts.push(text);
            const main = document.querySelector('main')!;
            const reply = document.createElement('div');
            reply.setAttribute('data-chatgpt-assistant-response', '');
            if (summaryCallCount === 1) {
                reply.innerHTML = `<project_info>Project: Browcall extension</project_info><div class="turn-action-controls"><button aria-label="Copy"></button></div>`;
            } else {
                reply.innerHTML = `<current_task>Task batch #${summaryCallCount}</current_task><div class="turn-action-controls"><button aria-label="Copy"></button></div>`;
            }
            main.appendChild(reply);
        });

        // Turns 1..2: must NOT summarize or switch
        for (let i = 1; i <= 2; i++) {
            (app as any).totalTurnsInThread = i;
            (app as any).turnsSinceLastSummary = i;
            await (app as any).onAfterTaskComplete({ uuid: `u-${i}`, text: `msg ${i}` });
        }
        expect(summaryCallCount).toBe(0);
        expect(sidebarClicked).toBe(false);
        expect(await getSummaryHistory(undefined, 42)).toHaveLength(0);

        // Turn 3 (Batch 1): emits Project Information prompt first & saves project_info slot
        (app as any).totalTurnsInThread = 3;
        (app as any).turnsSinceLastSummary = 3;
        await (app as any).onAfterTaskComplete({ uuid: 'u-3', text: 'msg 3' });

        expect(summaryCallCount).toBe(1);
        expect(submittedPrompts[0]).toContain('<project_info>');
        expect(sidebarClicked).toBe(false);
        expect((app as any).turnsSinceLastSummary).toBe(0);

        // Turn 6 (Batch 2): emits Current Task update prompt & creates current_task slot
        (app as any).totalTurnsInThread = 5;
        (app as any).turnsSinceLastSummary = 2;
        await (app as any).onAfterTaskComplete({ uuid: 'u-5', text: 'msg 5' });
        expect(summaryCallCount).toBe(1);

        (app as any).totalTurnsInThread = 6;
        (app as any).turnsSinceLastSummary = 3;
        await (app as any).onAfterTaskComplete({ uuid: 'u-6', text: 'msg 6' });
        expect(summaryCallCount).toBe(2);
        expect(submittedPrompts[1]).toContain('<current_task>');

        // Turn 9 (Batch 3): updates Current Task in-place (still only 2 entries total)
        (app as any).totalTurnsInThread = 9;
        (app as any).turnsSinceLastSummary = 3;
        await (app as any).onAfterTaskComplete({ uuid: 'u-9', text: 'msg 9' });
        expect(summaryCallCount).toBe(3);
        expect(submittedPrompts[2]).toContain('Task batch #2');

        const stored = await getSummaryHistory(undefined, 42);
        expect(stored).toHaveLength(2);
        const slots = await getSummarySlots(undefined, 42);
        expect(slots.projectInfo).toMatchObject({
            slot: 'project_info',
            turnStart: 1,
            turnEnd: 3,
            summary: 'Project: Browcall extension',
        });
        expect(slots.currentTask).toMatchObject({
            slot: 'current_task',
            turnStart: 7,
            turnEnd: 9,
            summary: 'Task batch #3',
        });
        expect(storageData[SUMMARY_HISTORY_BY_TAB_STORAGE_KEY]).toBeDefined();
    });

    it('caps oversized reload history and system prompt when seeding a new chat in current tab', async () => {
        mountChatDom(true);

        await upsertSummarySlot({
            slot: 'project_info',
            summary: 'P'.repeat(2000),
            turnStart: 1,
            turnEnd: 3,
            maxChars: 1500,
            tabId: 42,
        });
        await upsertSummarySlot({
            slot: 'current_task',
            summary: 'T'.repeat(2500),
            turnStart: 4,
            turnEnd: 6,
            maxChars: 2000,
            tabId: 42,
        });

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).rotationConfig = {
            ...DEFAULT_CONTEXT_ROTATION_CONFIG,
            noTruncateHistory: false,
            switchMode: 'in_tab_new_chat',
            maxReloadHistoryChars: 1400,
            maxReloadSystemChars: 400,
        };

        document.getElementById('bannerNewChat')!.addEventListener('click', () => {
            wireBlankChatReply();
        });

        const res = await app.triggerManualContextRotate();
        expect(res.ok).toBe(true);

        const promptInput = document.getElementById('prompt-textarea')!;
        expect(promptInput.textContent!.length).toBeLessThanOrEqual(2100);
        expect(promptInput.textContent).toContain('[Project Information]');
        expect(promptInput.textContent).toContain('[Current Task (Turns 4-6)]');
    });

    it('reapplies user-edited stored summary history when switching on "Context window full" popup', async () => {
        mountChatDom(true);

        await appendSummaryHistoryEntry({
            summary: 'User edited checkpoint: auth.ts refactored',
            turnStart: 1,
            turnEnd: 5,
            source: 'edited',
            tabId: 42,
        });

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).rotationConfig = { ...DEFAULT_CONTEXT_ROTATION_CONFIG, switchMode: 'in_tab_new_chat' };

        let clickedBannerNewChat = false;
        document.getElementById('bannerNewChat')!.addEventListener('click', () => {
            clickedBannerNewChat = true;
            wireBlankChatReply();
        });

        const res = await app.triggerManualContextRotate();
        expect(res.ok).toBe(true);
        expect(clickedBannerNewChat).toBe(true);

        const promptInput = document.getElementById('prompt-textarea')!;
        expect(promptInput.textContent).toContain('[System Instructions]');
        expect(promptInput.textContent).toContain('[Previous Session Summary History — Reapplied]');
        expect(promptInput.textContent).toContain('User edited checkpoint: auth.ts refactored');
        expect(promptInput.textContent).not.toContain('Backend fallback summary');

        const resetMsg = wsSent.find((m) => m.type === CommuteEvent.ContextReset);
        expect(resetMsg).toBeDefined();
        expect(resetMsg.data.contextReloaded).toBe(true);
    });

    it('retries once when message cannot reach on attempt 1, and switches tab on attempt 2 failure', async () => {
        mountChatDom(false);

        await appendSummaryHistoryEntry({
            summary: 'Saved checkpoint before unreachable error',
            turnStart: 1,
            turnEnd: 5,
            source: 'auto_5_turns',
            tabId: 42,
        });

        // Lock composer so submitPromptText returns false on attempt 1 & attempt 2
        const inputEl = document.getElementById('prompt-textarea')!;
        inputEl.setAttribute('aria-disabled', 'true');

        let switchedBySidebar = false;
        document.getElementById('sidebarNewChat')!.addEventListener('click', () => {
            switchedBySidebar = true;
            wireBlankChatReply();
        });

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).rotationConfig = { ...DEFAULT_CONTEXT_ROTATION_CONFIG, switchMode: 'in_tab_new_chat' };
        vi.spyOn(app as any, 'observeOpenAIResponse').mockImplementation(() => undefined);

        await app.start({ uuid: 'u-reach', text: 'Deliver this prompt', outputFormat: 'plain' });

        expect(switchedBySidebar).toBe(true);
        const resetMsg = wsSent.find((m) => m.type === CommuteEvent.ContextReset);
        expect(resetMsg).toBeDefined();
        // After switching and reloading history, the original prompt is submitted on the fresh tab
        expect(document.getElementById('prompt-textarea')!.textContent).toBe('Deliver this prompt');
    });

    it('supports new_chrome_tab mode by preparing WS handoff and requesting SwitchToNewChatTab with stored history', async () => {
        mountChatDom(true);

        await appendSummaryHistoryEntry({
            summary: 'Stored summary for new Chrome tab',
            turnStart: 1,
            turnEnd: 5,
            source: 'auto_5_turns',
            tabId: 42,
        });

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).rotationConfig = {
            ...DEFAULT_CONTEXT_ROTATION_CONFIG,
            switchMode: 'new_chrome_tab',
            closeOldTabOnSwitch: true,
        };

        const res = await app.triggerManualContextRotate();
        expect(res.ok).toBe(true);

        const prepareMsg = wsSent.find((m) => m.type === CommuteEvent.TabSwitchPrepare);
        expect(prepareMsg).toBeDefined();

        const switchMsg = runtimeMessages.find((m) => m.source === ConnectWindowEnum.SwitchToNewChatTab);
        expect(switchMsg).toBeDefined();
        expect(switchMsg.payload.compactSummary).toContain('Stored summary for new Chrome tab');
        expect(switchMsg.payload.closeOldTab).toBe(true);
    });

    it('preserves complete plan without truncation or skipping when noTruncateHistory is enabled', async () => {
        mountChatDom(true);
        const fullPlan = `PLAN_START\n${'Step detail line. '.repeat(260)}\nPLAN_END`;

        await upsertSummarySlot({
            slot: 'current_task',
            summary: fullPlan,
            turnStart: 1,
            turnEnd: 3,
            noTruncate: true,
            tabId: 42,
        });

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).rotationConfig = {
            ...DEFAULT_CONTEXT_ROTATION_CONFIG,
            noTruncateHistory: true,
            switchMode: 'in_tab_new_chat',
        };

        document.getElementById('bannerNewChat')!.addEventListener('click', () => {
            wireBlankChatReply();
        });

        const res = await app.triggerManualContextRotate();
        expect(res.ok).toBe(true);

        const promptInput = document.getElementById('prompt-textarea')!;
        expect(promptInput.textContent).toContain('PLAN_START');
        expect(promptInput.textContent).toContain('PLAN_END');
        expect(promptInput.textContent).not.toContain('...[truncated]');
    });

    it('never reloads the browser page when switching in-tab fails to find a New Chat button', async () => {
        document.body.innerHTML = `
            <main>
                <div data-message-author-role="user">Old turn</div>
                <div data-chatgpt-assistant-response>Old reply</div>
                <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="prompt-textarea"></div>
                <button type="submit" aria-label="Send" id="sendBtn">Send</button>
            </main>
        `;

        const assignSpy = vi.fn();
        const originalLocation = window.location;
        Object.defineProperty(window, 'location', {
            configurable: true,
            value: { ...originalLocation, href: 'https://chatgpt.com/c/old', assign: assignSpy },
        });

        try {
            const app = new OpenAIContentApp();
            (app as any).socket = mockWs;
            (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
            (app as any).rotationConfig = { ...DEFAULT_CONTEXT_ROTATION_CONFIG, switchMode: 'in_tab_new_chat' };
            vi.spyOn(app as any, 'waitForBlankNewChat').mockResolvedValue(false);

            const res = await app.triggerManualContextRotate();
            expect(res.ok).toBe(true);
            expect(assignSpy).not.toHaveBeenCalled();
            const resetMsg = wsSent.find((m) => m.type === CommuteEvent.ContextReset);
            expect(resetMsg).toBeDefined();
            expect(resetMsg.data.contextReloaded).toBe(false);
        } finally {
            Object.defineProperty(window, 'location', {
                configurable: true,
                value: originalLocation,
            });
        }
    });

    it('waits for disabled Send button to become enabled so summary/reload prompts do not stay stuck in input box', async () => {
        document.body.innerHTML = `
            <main>
                <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="prompt-textarea"></div>
                <button type="submit" aria-label="Send" id="sendBtn" disabled>Send</button>
            </main>
        `;

        const sendBtn = document.getElementById('sendBtn') as HTMLButtonElement;
        let clicked = false;
        setTimeout(() => {
            sendBtn.disabled = false;
        }, 150);
        sendBtn.addEventListener('click', () => {
            clicked = true;
            document.getElementById('prompt-textarea')!.textContent = '';
            const main = document.querySelector('main')!;
            const reply = document.createElement('div');
            reply.setAttribute('data-chatgpt-assistant-response', '');
            reply.innerHTML = 'READY<div class="turn-action-controls"><button aria-label="Copy"></button></div>';
            main.appendChild(reply);
        });

        const app = new OpenAIContentApp();
        const ok = await (app as any).submitPromptText('Load this summary history');
        expect(ok).toBe(true);
        expect(clicked).toBe(true);
    });

    it('does not leak previous response or stop SSE before new ChatGPT response finishes', async () => {
        mountChatDom(false);
        // Mark the existing previous turn as completed
        const prevReply = document.querySelector('[data-chatgpt-assistant-response]')!;
        prevReply.innerHTML = 'Previous finished answer<div class="turn-action-controls"><button aria-label="Copy"></button></div>';

        const app = new OpenAIContentApp();
        const emitted: any[] = [];
        (app as any).socket = {
            readyState: 1,
            send: vi.fn((raw: string) => emitted.push(JSON.parse(raw))),
        };
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).messageUuid = 'req-new-turn';

        const sendBtn = document.getElementById('sendBtn')!;
        sendBtn.addEventListener('click', () => {
            document.getElementById('prompt-textarea')!.textContent = '';
        });

        await app.start({ uuid: 'req-new-turn', text: 'New question', outputFormat: 'plain' });

        // Trigger DOM mutations before the new turn exists — must NOT emit previous answer or stop!
        const marker = document.createElement('div');
        document.querySelector('main')!.appendChild(marker);
        await new Promise((r) => setTimeout(r, 350));
        expect(emitted).toHaveLength(0);

        // Now ChatGPT starts streaming (Stop button appears) and creates a new response element
        const main = document.querySelector('main')!;
        const stopBtn = document.createElement('button');
        stopBtn.setAttribute('aria-label', 'Stop');
        main.appendChild(stopBtn);

        const newReply = document.createElement('div');
        newReply.setAttribute('data-chatgpt-assistant-response', '');
        newReply.textContent = 'Fresh answer part 1';
        main.appendChild(newReply);

        await new Promise((r) => setTimeout(r, 350));
        expect(emitted.some((e) => e.type === 'stop')).toBe(false);
        expect(emitted.some((e) => e.type === 'answer' && e.data.text.includes('Fresh answer part 1'))).toBe(true);
        expect(emitted.some((e) => e.data?.text?.includes('Previous finished answer'))).toBe(false);

        // Finish streaming
        stopBtn.remove();
        newReply.innerHTML = 'Fresh answer part 1 + part 2<div class="turn-action-controls"><button aria-label="Copy"></button></div>';

        await new Promise((r) => setTimeout(r, 1300));
        const stopMsg = emitted.find((e) => e.type === 'stop');
        expect(stopMsg).toBeDefined();
        expect(emitted.filter((e) => e.type === 'answer').pop().data.text).toContain('Fresh answer part 1 + part 2');
    });

    it('preserves full conversation history when limit window hits before 5-turn summary or with unsummarized turns', async () => {
        document.body.innerHTML = `
            <nav><a data-testid="create-new-chat-button" id="sidebarNewChat">New chat</a></nav>
            <main>
                <div data-message-author-role="user">Build login API</div>
                <div data-message-author-role="assistant">Created /login endpoint</div>
                <div data-message-author-role="user">Add JWT refresh</div>
                <div data-message-author-role="assistant">Added refresh token handler</div>
                <div id="limitPopup">
                    <span>Context window full</span>
                    <span>Start a new chat with an automatic summary of this conversation</span>
                    <button id="bannerNewChat">New chat</button>
                </div>
                <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="prompt-textarea"></div>
                <button type="submit" aria-label="Send" id="sendBtn">Send</button>
            </main>
        `;

        // Also test resumePendingCompactReload preserving history when opening a new Chrome tab
        const pendingPayload = {
            compactSummary: 'Build login API -> Created /login endpoint -> Added refresh token handler',
            systemPrompt: 'System prompt',
            switchId: 'sw-limit-1',
        };
        const baseSendMessage = (globalThis as any).chrome.runtime.sendMessage;
        (globalThis as any).chrome.runtime.sendMessage = vi.fn(async (msg: any) => {
            if (msg.source === ConnectWindowEnum.GetPendingCompactReload) {
                return pendingPayload;
            }
            return baseSendMessage(msg);
        });

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).turnsSinceLastSummary = 2;

        // First verify acquireReloadContext extracts all DOM turns even without :nth-last-child(1)
        const reloadedCtx = await (app as any).acquireReloadContext();
        expect(reloadedCtx.compactSummary).toBeDefined();
        const compactReq = wsSent.find((m) => m.type === CommuteEvent.ContextCompactRequest);
        expect(compactReq.data.domTurns.length).toBeGreaterThanOrEqual(4);

        // Now verify new tab resume seeds the preserved history
        wireBlankChatReply();
        await (app as any).resumePendingCompactReload({ tabId: 99, apiPort: 8766, socketPort: 8765 });
        const promptInput = document.getElementById('prompt-textarea')!;
        expect(promptInput.textContent).toContain('Added refresh token handler');
        const resetMsg = wsSent.find((m) => m.type === CommuteEvent.ContextReset);
        expect(resetMsg.data.contextReloaded).toBe(true);
        expect(resetMsg.data.switchId).toBe('sw-limit-1');
    });

    it('does not trigger RETRYING (2/2) or duplicate-send once the user message turn is delivered in DOM', async () => {
        mountChatDom(false);

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).rotationConfig = {
            ...DEFAULT_CONTEXT_ROTATION_CONFIG,
            reachTimeoutMs: 250,
        };
        (app as any).messageUuid = 'u-no-dup';

        let sendCount = 0;
        document.getElementById('sendBtn')!.addEventListener('click', () => {
            sendCount += 1;
            document.getElementById('prompt-textarea')!.textContent = '';
            const main = document.querySelector('main')!;
            const userTurn = document.createElement('div');
            userTurn.setAttribute('data-message-author-role', 'user');
            userTurn.textContent = 'Slow thinking prompt';
            main.appendChild(userTurn);
        });

        await app.start({ uuid: 'u-no-dup', text: 'Slow thinking prompt', outputFormat: 'plain' });
        // Wait well past reachTimeoutMs (250ms) + retry delay (300ms) while ChatGPT is "thinking"
        await new Promise((r) => setTimeout(r, 750));

        expect(sendCount).toBe(1);
        (app as any).observer?.disconnect();
    });

    it('preserves multi-line ProseMirror paragraphs when execCommand converts newlines and submits cleanly', async () => {
        document.body.innerHTML = `
            <main>
                <div contenteditable="true" id="prompt-textarea"><p><br></p></div>
                <button type="submit" data-testid="send-button" id="sendBtn">Send</button>
            </main>
        `;

        const editor = document.getElementById('prompt-textarea')!;
        // Simulate ProseMirror splitting multiline insertText into <p> tags (without \n in textContent)
        (document as any).execCommand = vi.fn((cmd: string, _ui?: boolean, val?: string) => {
            if (cmd === 'delete') {
                editor.innerHTML = '';
                return true;
            }
            if (cmd === 'insertText' && typeof val === 'string') {
                editor.innerHTML = '';
                for (const line of val.split('\n')) {
                    const p = document.createElement('p');
                    p.textContent = line;
                    editor.appendChild(p);
                }
                return true;
            }
            return false;
        });

        let submittedParagraphCount = 0;
        document.getElementById('sendBtn')!.addEventListener('click', () => {
            submittedParagraphCount = editor.querySelectorAll('p').length;
            editor.innerHTML = '';
            const main = document.querySelector('main')!;
            const reply = document.createElement('div');
            reply.setAttribute('data-chatgpt-assistant-response', '');
            reply.innerHTML = 'READY<div class="turn-action-controls"><button aria-label="Copy"></button></div>';
            main.appendChild(reply);
        });

        const app = new OpenAIContentApp();
        const multilinePrompt = '[System Instructions]\nBe concise.\n\n[Previous Session Summary History — Reapplied]\nLine A\nLine B';
        const ok = await (app as any).submitPromptText(multilinePrompt);

        expect(ok).toBe(true);
        expect(submittedParagraphCount).toBe(6);
    });

    it('ignores hidden display:none cached ChatGPT threads and submits into the visible active composer', async () => {
        document.body.innerHTML = `
            <main>
                <div style="display: none !important;">
                    <form data-chatgpt-composer>
                        <div data-composer-input>
                            <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="hidden-input">Old draft</div>
                        </div>
                        <button type="submit" aria-label="Send" id="hiddenSend">Send</button>
                    </form>
                </div>
                <div>
                    <form data-chatgpt-composer>
                        <div data-composer-input>
                            <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="active-input"></div>
                        </div>
                        <button type="submit" aria-label="Send" id="activeSend">Send</button>
                    </form>
                </div>
            </main>
        `;

        let hiddenClicked = false;
        let activeClicked = false;
        document.getElementById('hiddenSend')!.addEventListener('click', () => {
            hiddenClicked = true;
        });
        document.getElementById('activeSend')!.addEventListener('click', () => {
            activeClicked = true;
            document.getElementById('active-input')!.textContent = '';
        });

        const app = new OpenAIContentApp();
        const ok = await (app as any).submitPromptText('Hello active chat');

        expect(ok).toBe(true);
        expect(hiddenClicked).toBe(false);
        expect(activeClicked).toBe(true);
        expect(document.getElementById('hidden-input')!.textContent).toBe('Old draft');
    });

    it('ignores tab switch and stops popup watcher when tab is not connected', async () => {
        document.body.innerHTML = `
            <nav><a data-testid="create-new-chat-button" id="sidebarNewChat">New chat</a></nav>
            <main>
                <div id="limitPopup">
                    <span>Context window full</span>
                    <button id="bannerNewChat">New chat</button>
                </div>
                <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="prompt-textarea"></div>
            </main>
        `;

        let clicked = false;
        document.getElementById('bannerNewChat')!.addEventListener('click', () => {
            clicked = true;
        });

        const app = new OpenAIContentApp();
        // Case 1: Never connected (no windowSession / no open socket)
        const resDisconnected = await app.triggerManualContextRotate();
        expect(resDisconnected.ok).toBe(false);
        expect(clicked).toBe(false);

        const performRes = await (app as any).performSwitchAndReload('idle_popup_forced', {
            popupNewChatButton: document.getElementById('bannerNewChat'),
        });
        expect(performRes).toEqual({ switchedToNewTab: false });
        expect(clicked).toBe(false);

        // Case 2: Connected then disconnected -> popup watcher stops and switch is ignored
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };
        (app as any).startPopupWatcher();
        expect((app as any).popupObserver).toBeDefined();

        app.abortActiveTasks();
        expect((app as any).popupObserver).toBeUndefined();
        expect((app as any).isSessionConnected()).toBe(false);

        const resAfterDisconnect = await app.triggerManualContextRotate();
        expect(resAfterDisconnect.ok).toBe(false);
        expect(clicked).toBe(false);
    });

    it('reassembles ChatStreamStart/Chunk/End and streams large payload into input across frames', async () => {
        document.body.innerHTML = `
            <main>
                <form data-chatgpt-composer>
                    <div data-composer-input>
                        <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="active-input"></div>
                    </div>
                    <button type="submit" aria-label="Send" id="activeSend">Send</button>
                </form>
            </main>
        `;

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };

        const largePrompt = Array.from({ length: 180 }, (_, i) => `Line ${i}: large project prompt context`).join('\n');
        let capturedInsertedText = '';
        document.getElementById('activeSend')!.addEventListener('click', () => {
            capturedInsertedText = document.getElementById('active-input')!.textContent || '';
            document.getElementById('active-input')!.textContent = '';
            const main = document.querySelector('main')!;
            const reply = document.createElement('div');
            reply.setAttribute('data-chatgpt-assistant-response', '');
            reply.innerHTML = 'Done<div class="turn-action-controls"><button aria-label="Copy"></button></div>';
            main.appendChild(reply);
        });

        const enqueued: any[] = [];
        vi.spyOn(app as any, 'enqueueTask').mockImplementation((task: any) => {
            enqueued.push(task);
        });

        // Simulate receiving ChatStreamStart -> ChatStreamChunk -> ChatStreamEnd via WS listener
        const messageListener = mockWs.addEventListener.mock.calls.find((c: any[]) => c[0] === 'message')?.[1];
        // Direct invocation of connect() binds listener on socket
        (app as any).socket = mockWs;
        const listeners: Array<(ev: any) => void> = [];
        const streamSocket = {
            readyState: 1,
            addEventListener: (_type: string, cb: (ev: any) => void) => listeners.push(cb),
            send: vi.fn(),
        };
        (app as any).socket = streamSocket;
        const origConnect = (app as any).connect;
        expect(typeof origConnect).toBe('function');

        // Directly drive finalizeIncomingStream + submitPromptText with chunked input
        await (app as any).finalizeIncomingStream(
            { uuid: 'stream-1', outputFormat: 'markdown' },
            [largePrompt.slice(0, 3000), largePrompt.slice(3000)]
        );
        expect(enqueued).toHaveLength(1);
        expect(enqueued[0].text).toBe(largePrompt);
        expect(enqueued[0].streamChunks.length).toBeGreaterThan(1);

        const ok = await (app as any).submitPromptText(enqueued[0].text, {
            chunks: enqueued[0].streamChunks,
            signature: enqueued[0].streamSignature,
        });
        expect(ok).toBe(true);
        expect(capturedInsertedText.replace(/\s+/g, '')).toBe(largePrompt.replace(/\s+/g, ''));
        void messageListener;
    });

    it('detects completion when .turn-action-controls sits on [data-talvt-turn-state="complete"] 5 levels above response', async () => {
        document.body.innerHTML = `
            <main>
                <div class="group flex flex-col" data-talvt-turn-state="streaming" id="turnRoot">
                    <div data-turn-transcript="live">
                        <div class="l0nj51Mb">
                            <div data-transcript-key="user-message-0">
                                <div data-user-message-bubble="true">Hello</div>
                                <div class="turn-action-controls">
                                    <button aria-label="Copy message" data-state="closed"></button>
                                </div>
                            </div>
                        </div>
                        <div class="l0nj51Mb">
                            <div data-transcript-key="assistant-message-0" data-turn-response="answer">
                                <div class="BQZwFn7g">
                                    <div data-chatgpt-assistant-response="">Streaming answer...</div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <div data-composer-input="">
                    <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT"></div>
                </div>
            </main>
        `;

        const app = new OpenAIContentApp();

        // While streaming (even without Stop button), user-turn [data-state="closed"] must NOT trigger completion
        expect(app.isResponseComplete()).toBe(false);

        // If turn state changes to complete without assistant action controls, still wait for assistant controls
        const turnRoot = document.getElementById('turnRoot')!;
        turnRoot.setAttribute('data-talvt-turn-state', 'complete');
        expect(app.isResponseComplete()).toBe(false);

        // Once sibling .turn-action-controls mounts under [data-talvt-turn-state="complete"], completion is detected
        const actions = document.createElement('div');
        actions.className = 'turn-action-controls';
        actions.innerHTML = '<button aria-label="Copy" data-state="closed"></button>';
        turnRoot.appendChild(actions);
        expect(app.isResponseComplete()).toBe(true);
    });

    it('excludes pre-existing DOM turns from previous sessions when starting a fresh session on an occupied tab', async () => {
        document.body.innerHTML = `
            <main>
                <div data-message-author-role="user">Old session question</div>
                <div data-message-author-role="assistant">Old session answer</div>
                <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="prompt-textarea"></div>
                <button type="submit" aria-label="Send" id="sendBtn">Send</button>
            </main>
        `;

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };

        const baseSendMessage = (globalThis as any).chrome.runtime.sendMessage;
        (globalThis as any).chrome.runtime.sendMessage = vi.fn(async (msg: any) => {
            if (msg.source === ConnectWindowEnum.GetPendingCompactReload) {
                return null;
            }
            return baseSendMessage(msg);
        });

        // Simulate fresh session start (no pending compact reload) on a tab with prior DOM turns
        await (app as any).resumePendingCompactReload({ tabId: 42, apiPort: 8766, socketPort: 8765 });

        await (app as any).acquireReloadContext();
        const compactReqBefore = wsSent.filter((m) => m.type === CommuteEvent.ContextCompactRequest).pop();
        expect(compactReqBefore.data.domTurns).toEqual([]);

        // Now add a new turn belonging to the current session
        const main = document.querySelector('main')!;
        const newUser = document.createElement('div');
        newUser.setAttribute('data-message-author-role', 'user');
        newUser.textContent = 'Current session question';
        const newAssistant = document.createElement('div');
        newAssistant.setAttribute('data-message-author-role', 'assistant');
        newAssistant.textContent = 'Current session answer';
        main.appendChild(newUser);
        main.appendChild(newAssistant);
        (app as any).turnsSinceLastSummary = 1;

        await (app as any).acquireReloadContext();
        const compactReqAfter = wsSent.filter((m) => m.type === CommuteEvent.ContextCompactRequest).pop();
        const sentTexts = compactReqAfter.data.domTurns.map((t: any) => t.text);
        expect(sentTexts).toEqual(['Current session question', 'Current session answer']);
    });

    it('transitions HUD label out of PARSING INPUT (never stuck at 100%) and accepts ProseMirror markdown normalization without cascading', async () => {
        document.body.innerHTML = `
            <div id="contentAppStatus">
                <div id="hudOccupiedBadge" class="hud-hidden">
                    <span id="hudOccupiedLabel">TASK RUNNING</span>
                </div>
            </div>
            <main>
                <form data-chatgpt-composer>
                    <div data-composer-input>
                        <div role="textbox" contenteditable="true" aria-label="Ask ChatGPT" id="active-input"></div>
                    </div>
                    <button type="submit" aria-label="Send" id="activeSend">Send</button>
                </form>
            </main>
        `;

        const labelEl = document.getElementById('hudOccupiedLabel')!;
        const observedLabels: string[] = [];
        const labelObserver = new MutationObserver(() => {
            if (labelEl.textContent) observedLabels.push(labelEl.textContent);
        });
        labelObserver.observe(labelEl, { childList: true, characterData: true, subtree: true });

        const editor = document.getElementById('active-input')!;
        const pasteSpy = vi.fn();
        editor.addEventListener('paste', pasteSpy);

        // Simulate ProseMirror stripping markdown tokens (#, **, `) during chunked execCommand insertText
        (document as any).execCommand = vi.fn((cmd: string, _ui?: boolean, val?: string) => {
            if (cmd === 'delete') {
                editor.textContent = '';
                return true;
            }
            if (cmd === 'insertText' && typeof val === 'string') {
                const normalized = val.replace(/^#+\s*/gm, '').replace(/\*\*/g, '').replace(/`/g, '');
                editor.textContent = (editor.textContent || '') + normalized;
                return true;
            }
            return false;
        });

        document.getElementById('activeSend')!.addEventListener('click', () => {
            editor.textContent = '';
            const main = document.querySelector('main')!;
            const userTurn = document.createElement('div');
            userTurn.setAttribute('data-message-author-role', 'user');
            userTurn.textContent = 'Sent';
            main.appendChild(userTurn);
        });

        const markdownPrompt = Array.from(
            { length: 140 },
            (_, i) => `## Section ${i}\nCheck **status** for \`item_${i}\` in final verification block`
        ).join('\n');

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };

        await app.start({ uuid: 'u-hud-1', text: markdownPrompt, outputFormat: 'plain' });
        labelObserver.disconnect();

        // Strategy 1 accepted ProseMirror normalization -> never fell through to paste (Strategy 2)
        expect(pasteSpy).not.toHaveBeenCalled();
        // Progress never hit "PARSING INPUT 100%" and transitioned cleanly through SUBMITTING -> TASK RUNNING
        expect(observedLabels.some((l) => l === 'PARSING INPUT 100%')).toBe(false);
        expect(observedLabels.some((l) => l.startsWith('PARSING INPUT '))).toBe(true);
        expect(observedLabels).toContain('VERIFYING INPUT...');
        expect(observedLabels).toContain('SUBMITTING...');
        expect(labelEl.textContent).toBe('TASK RUNNING');

        // Also ensure a dropped trailing chunk is still rejected by matchesInsertedText
        const sig = (await (app as any).promptStreamWorker.prepareChunks(markdownPrompt)).signature;
        const truncated = markdownPrompt.slice(0, Math.floor(markdownPrompt.length * 0.92));
        expect(await (app as any).matchesInsertedText(truncated, sig, markdownPrompt)).toBe(false);

        (app as any).observer?.disconnect();
    });

    it('clears TASK RUNNING, sends stop, and closes WS if occupyTab throws Extension context invalidated', async () => {
        document.body.innerHTML = `
            <div id="contentAppStatus">
                <div id="hudOccupiedBadge" class="hud-hidden">
                    <span id="hudOccupiedLabel">TASK RUNNING</span>
                </div>
            </div>
        `;

        const closeSpy = vi.fn();
        mockWs.close = closeSpy;
        (globalThis as any).chrome.runtime.sendMessage = vi.fn(async (msg: any) => {
            if (msg.source === ConnectWindowEnum.PollingSession) return true;
            if (msg.source === ConnectWindowEnum.Occupied) {
                throw new Error('Extension context invalidated.');
            }
            return { ok: true };
        });

        const app = new OpenAIContentApp();
        (app as any).socket = mockWs;
        (app as any).windowSession = { tabId: 42, apiPort: 8766, socketPort: 8765 };

        (app as any).enqueueTask({ uuid: 'u-invalidated', text: 'hello', outputFormat: 'plain' });
        await new Promise((r) => setTimeout(r, 50));

        expect(wsSent.some((m) => m.type === 'stop' && m.data?.uuid === 'u-invalidated')).toBe(true);
        expect(closeSpy).toHaveBeenCalledTimes(1);
        expect(document.getElementById('hudOccupiedBadge')!.classList.contains('hud-hidden')).toBe(true);
        expect((app as any).isProcessingQueue).toBe(false);
    });

    it('detects completion when .turn-action-controls sits 4-5 div levels above response without leaking prior turns', () => {
        // Mirror live chatgpt.com nesting where parentElement.parentElement stops at [data-turn-response="answer"]
        document.body.innerHTML = `
            <main id="thread">
                <div class="turn-pair" id="turn1">
                    <div data-turn-activity-window="">
                        <div>
                            <div data-transcript-key="assistant-message-0" data-turn-response="answer">
                                <div>
                                    <div data-chatgpt-assistant-response="" id="resp1">Old reply</div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="turn-action-controls">
                        <button aria-label="Copy" data-state="closed">Copy</button>
                    </div>
                </div>
                <div class="turn-pair" id="turn2">
                    <div data-turn-activity-window="">
                        <div>
                            <div data-transcript-key="assistant-message-1" data-turn-response="answer">
                                <div>
                                    <div data-chatgpt-assistant-response="" id="resp2">In-progress reply</div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </main>
        `;

        const app = new OpenAIContentApp();
        // Turn 2 has no .turn-action-controls yet -> MUST NOT falsely match Turn 1's Copy button
        expect(app.isResponseComplete()).toBe(false);

        // Once ChatGPT mounts .turn-action-controls on Turn 2 (5 levels above #resp2) -> MUST return true
        const controls = document.createElement('div');
        controls.className = 'turn-action-controls';
        controls.innerHTML = '<button aria-label="Copy" data-state="closed">Copy</button>';
        document.getElementById('turn2')!.appendChild(controls);

        expect(app.isResponseComplete()).toBe(true);
    });
});
