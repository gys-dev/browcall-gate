import WebSocket from 'ws';
import { CommuteEvent } from 'interfaces';
import { WebSocketServer } from './websocket';

function connectClient(
  port: number,
  registerData: Record<string, unknown>
): Promise<{ ws: WebSocket; messages: any[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const messages: any[] = [];
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      messages.push(msg);
      if (msg.type === CommuteEvent.RegisterResponse) {
        resolve({ ws, messages });
      }
    });
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: CommuteEvent.Register, data: registerData }));
    });
  });
}

function sendRpc(ws: WebSocket, type: CommuteEvent, responseType: CommuteEvent, data: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = setTimeout(() => {
      ws.off('message', listener);
      reject(new Error(`RPC timeout for ${responseType}`));
    }, 5000);

    const listener = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === responseType && msg.data?.requestId === requestId) {
        clearTimeout(timer);
        ws.off('message', listener);
        resolve(msg.data);
      }
    };
    ws.on('message', listener);
    ws.send(JSON.stringify({ type, data: { ...data, requestId } }));
  });
}

describe('WebSocketServer context reset & tab switch handoff', () => {
  let server: WebSocketServer;
  let port: number;

  beforeEach(() => {
    server = new WebSocketServer({
      port: 0,
      compactTargetChars: 1200,
    });
    port = server.getListeningPort();
  });

  afterEach(async () => {
    await server.close();
    await new Promise((r) => setTimeout(r, 30));
  });

  it('tracks systemPrompt & fallback transcript, and resets state on ContextReset', async () => {
    const worker = await connectClient(port, { tabId: 102, host: 'chatgpt.com' });

    worker.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.Chat) {
        worker.ws.send(JSON.stringify({ type: 'answer', data: { uuid: msg.data.uuid, text: 'Answer for turn 1' } }));
        worker.ws.send(JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'Answer for turn 1' } }));
      }
    });

    const result = await new Promise<string>((resolve) => {
      server.sendRequest(
        {
          type: CommuteEvent.Chat,
          data: {
            uuid: 'req-1',
            text: 'First prompt',
            initialContext: { system: 'You are helpful.', initialUser: 'First prompt' },
            outputFormat: 'plain',
          },
        },
        (type, resp) => {
          if (type === 'stop') resolve(resp);
        }
      );
    });

    expect(result).toBe('Answer for turn 1');

    const compactRes = await sendRpc(
      worker.ws,
      CommuteEvent.ContextCompactRequest,
      CommuteEvent.ContextCompactResponse,
      {}
    );
    expect(compactRes.compactSummary).toContain('First prompt');
    expect(compactRes.systemPrompt).toBe('You are helpful.');

    const resetRes = await sendRpc(
      worker.ws,
      CommuteEvent.ContextReset,
      CommuteEvent.ContextResetResponse,
      { compactSummary: 'User edited history', contextReloaded: true }
    );
    expect(resetRes.rotationCount).toBe(1);
    expect(resetRes.contextInitialized).toBe(true);

    const summary = server.getConnectionsSummary();
    expect(summary[0]).toMatchObject({
      tabId: 102,
      contextInitialized: true,
      rotationCount: 1,
    });

    worker.ws.close();
  });

  it('parks in-flight request across TabSwitchPrepare and replays it on new Chrome tab ContextReset', async () => {
    const oldTab = await connectClient(port, { tabId: 201, host: 'chatgpt.com' });

    const oldSeen: string[] = [];
    oldTab.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.Chat) {
        oldSeen.push(msg.data.uuid);
      }
    });

    const finalResponsePromise = new Promise<string>((resolve) => {
      server.sendRequest(
        {
          type: CommuteEvent.Chat,
          data: { uuid: 'req-handoff', text: 'Continue task after tab switch', outputFormat: 'plain' },
        },
        (type, resp) => {
          if (type === 'stop') resolve(resp);
        }
      );
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(oldSeen).toEqual(['req-handoff']);

    const prep = await sendRpc(
      oldTab.ws,
      CommuteEvent.TabSwitchPrepare,
      CommuteEvent.TabSwitchPrepareResponse,
      { switchId: 'sw-1' }
    );
    expect(prep.ok).toBe(true);
    expect(prep.parkedCount).toBe(1);

    oldTab.ws.close();
    await new Promise((r) => setTimeout(r, 50));

    const newTab = await connectClient(port, {
      tabId: 202,
      host: 'chatgpt.com',
      switchId: 'sw-1',
    });

    newTab.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.Chat) {
        newTab.ws.send(
          JSON.stringify({ type: 'answer', data: { uuid: msg.data.uuid, text: 'Replayed on new tab!' } })
        );
        newTab.ws.send(
          JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'Replayed on new tab!' } })
        );
      }
    });

    await sendRpc(newTab.ws, CommuteEvent.ContextReset, CommuteEvent.ContextResetResponse, {
      switchId: 'sw-1',
      compactSummary: 'Handed off summary',
      contextReloaded: true,
    });

    const finalText = await finalResponsePromise;
    expect(finalText).toBe('Replayed on new tab!');

    newTab.ws.close();
  });

  it('attaches projectContext + customInitialPrompt on first turn & blank reset, but excludes when contextReloaded is true', async () => {
    await server.close();
    server = new WebSocketServer({
      port: 0,
      compactTargetChars: 1200,
      projectContextProvider: async () => '[Project Context — Active Local Bridges]\n- Workspace: my_app',
    });
    port = server.getListeningPort();

    const worker = await connectClient(port, {
      tabId: 301,
      host: 'chatgpt.com',
      customInitialPrompt: 'Always run yarn test before finishing.',
    });

    const receivedTexts: string[] = [];
    worker.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.Chat) {
        receivedTexts.push(msg.data.text);
        worker.ws.send(JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'OK' } }));
      }
    });

    const runChat = (uuid: string, text: string) =>
      new Promise<string>((resolve) => {
        server.sendRequest(
          { type: CommuteEvent.Chat, data: { uuid, text, outputFormat: 'plain' } },
          (type, resp) => {
            if (type === 'stop') resolve(resp);
          }
        );
      });

    // Turn 1 (first connect): includes projectContext + customInitialPrompt + user text
    await runChat('turn-1', 'Hello project');
    expect(receivedTexts[0]).toContain('[Project Context — Active Local Bridges]');
    expect(receivedTexts[0]).toContain('Always run yarn test before finishing.');
    expect(receivedTexts[0]).toContain('Hello project');

    // Turn 2: does NOT repeat projectContext or customInitialPrompt
    await runChat('turn-2', 'Follow-up prompt');
    expect(receivedTexts[1]).toBe('Follow-up prompt');

    // Switch with preserved history (contextReloaded: true): excludes initial project context
    await sendRpc(worker.ws, CommuteEvent.ContextReset, CommuteEvent.ContextResetResponse, {
      compactSummary: 'Preserved summary',
      contextReloaded: true,
    });
    await runChat('turn-3', 'After switch with history');
    expect(receivedTexts[2]).toBe('After switch with history');

    // Blank reset (contextReloaded: false): re-attaches projectContext + customInitialPrompt
    await sendRpc(worker.ws, CommuteEvent.ContextReset, CommuteEvent.ContextResetResponse, {
      compactSummary: '',
      contextReloaded: false,
    });
    await runChat('turn-4', 'After blank reset');
    expect(receivedTexts[3]).toContain('[Project Context — Active Local Bridges]');
    expect(receivedTexts[3]).toContain('Always run yarn test before finishing.');
    expect(receivedTexts[3]).toContain('After blank reset');

    worker.ws.close();
  });

  it('sends CancelChat to browser when an in-flight request is cancelled', async () => {
    const worker = await connectClient(port, { tabId: 401, host: 'chatgpt.com' });
    const events: any[] = [];
    worker.ws.on('message', (raw) => {
      events.push(JSON.parse(raw.toString('utf8')));
    });

    server.sendRequest(
      { type: CommuteEvent.Chat, data: { uuid: 'cancel-me', text: 'Long prompt', outputFormat: 'plain' } },
      () => undefined
    );

    await new Promise((r) => setTimeout(r, 50));
    server.cancelRequest('cancel-me');
    await new Promise((r) => setTimeout(r, 50));

    const cancelEvent = events.find((e) => e.type === CommuteEvent.CancelChat);
    expect(cancelEvent).toBeDefined();
    expect(cancelEvent.data.uuid).toBe('cancel-me');

    worker.ws.close();
  });

  it('streams large prompts via ChatStreamStart, ChatStreamChunk, and ChatStreamEnd', async () => {
    await server.close();
    server = new WebSocketServer({
      port: 0,
      compactTargetChars: 1200,
      streamChunkThreshold: 1000,
      streamChunkSize: 600,
    });
    port = server.getListeningPort();

    const worker = await connectClient(port, { tabId: 501, host: 'chatgpt.com' });
    const events: any[] = [];
    const chunks: string[] = [];

    worker.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      events.push(msg);
      if (msg.type === CommuteEvent.ChatStreamChunk) {
        chunks[msg.data.index] = msg.data.chunk;
      } else if (msg.type === CommuteEvent.ChatStreamEnd) {
        worker.ws.send(
          JSON.stringify({
            type: 'stop',
            data: { uuid: msg.data.uuid, text: `Received ${chunks.join('').length} chars` },
          })
        );
      }
    });

    const largeText = Array.from({ length: 50 }, (_, i) => `Line ${i}: payload data`).join('\n');
    const result = await new Promise<string>((resolve) => {
      server.sendRequest(
        {
          type: CommuteEvent.Chat,
          data: { uuid: 'stream-large-1', text: largeText, outputFormat: 'markdown' },
        },
        (type, resp) => {
          if (type === 'stop') resolve(resp);
        }
      );
    });

    expect(events.some((e) => e.type === CommuteEvent.ChatStreamStart)).toBe(true);
    expect(events.filter((e) => e.type === CommuteEvent.ChatStreamChunk).length).toBeGreaterThan(1);
    expect(events.some((e) => e.type === CommuteEvent.ChatStreamEnd)).toBe(true);
    expect(chunks.join('')).toBe(largeText);
    expect(result).toBe(`Received ${largeText.length} chars`);

    worker.ws.close();
  });

  it('cancels parked handoffs and clears turns/lastSystemPrompt on freshSession Register', async () => {
    const oldTab = await connectClient(port, { tabId: 601, host: 'chatgpt.com' });

    const stoppedMessages: string[] = [];
    oldTab.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.Chat && msg.data.uuid === 'done-1') {
        oldTab.ws.send(JSON.stringify({ type: 'stop', data: { uuid: 'done-1', text: 'Old session reply' } }));
      }
    });

    await new Promise<void>((resolve) => {
      server.sendRequest(
        {
          type: CommuteEvent.Chat,
          data: {
            uuid: 'done-1',
            text: 'Old session prompt',
            initialContext: { system: 'Old system prompt', initialUser: 'Old session prompt' },
            outputFormat: 'plain',
          },
        },
        (type) => {
          if (type === 'stop') resolve();
        }
      );
    });

    // Queue a second request and park it via TabSwitchPrepare
    const parkedResultPromise = new Promise<string>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'parked-1', text: 'Stale parked task', outputFormat: 'plain' } },
        (type, resp) => {
          if (type === 'stop') {
            stoppedMessages.push(resp);
            resolve(resp);
          }
        }
      );
    });

    await new Promise((r) => setTimeout(r, 50));
    await sendRpc(oldTab.ws, CommuteEvent.TabSwitchPrepare, CommuteEvent.TabSwitchPrepareResponse, {
      switchId: 'sw-stale',
    });

    // Reconnect on the same tabId as a fresh session (no switchId, freshSession: true)
    const freshTab = await connectClient(port, {
      tabId: 601,
      host: 'chatgpt.com',
      freshSession: true,
    });

    const parkedReason = await parkedResultPromise;
    expect(parkedReason).toContain('session restarted');
    expect(stoppedMessages).toHaveLength(1);

    const compactRes = await sendRpc(
      freshTab.ws,
      CommuteEvent.ContextCompactRequest,
      CommuteEvent.ContextCompactResponse,
      {}
    );
    expect(compactRes.compactSummary).toBe('');
    expect(compactRes.systemPrompt).toBeUndefined();

    const summary = server.getConnectionsSummary();
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      tabId: 601,
      queuedCount: 0,
      inFlightCount: 0,
      turnCount: 0,
      contextInitialized: false,
    });

    freshTab.ws.close();
  });

  it('clears queue and cancels handoffs when ContextReset includes clearQueue and cancelHandoffs', async () => {
    const worker = await connectClient(port, { tabId: 701, host: 'chatgpt.com' });

    const stopped: string[] = [];
    const req1 = new Promise<string>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'q-1', text: 'In-flight task', outputFormat: 'plain' } },
        (type, resp) => {
          if (type === 'stop') {
            stopped.push(resp);
            resolve(resp);
          }
        }
      );
    });
    const req2 = new Promise<string>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'q-2', text: 'Queued task', outputFormat: 'plain' } },
        (type, resp) => {
          if (type === 'stop') {
            stopped.push(resp);
            resolve(resp);
          }
        }
      );
    });

    await new Promise((r) => setTimeout(r, 50));

    await sendRpc(worker.ws, CommuteEvent.ContextReset, CommuteEvent.ContextResetResponse, {
      clearQueue: true,
      cancelHandoffs: true,
      compactSummary: '',
      contextReloaded: false,
    });

    const [r1, r2] = await Promise.all([req1, req2]);
    expect(r1).toContain('queue cleared');
    expect(r2).toContain('queue cleared');
    expect(stopped).toHaveLength(2);

    worker.ws.close();
  });

  it('emits toolContract only once across initial and subsequent single-message tool requests', async () => {
    const worker = await connectClient(port, { tabId: 801, host: 'chatgpt.com' });
    const receivedTexts: string[] = [];

    worker.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.Chat) {
        receivedTexts.push(msg.data.text);
        worker.ws.send(JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'OK' } }));
      }
    });

    const toolContract = '[Browcall Tool Protocol]\nYou have access to tools:\n- read_file';

    const sendToolTurn = (uuid: string, text: string, withContract = true) =>
      new Promise<string>((resolve) => {
        server.sendRequest(
          {
            type: CommuteEvent.Chat,
            data: {
              uuid,
              text,
              ...(withContract
                ? {
                    initialContext: { system: toolContract, initialUser: '' },
                    injectToolContractIfMissing: true,
                  }
                : {}),
              outputFormat: 'markdown',
            },
          },
          (type, resp) => {
            if (type === 'stop') resolve(resp);
          }
        );
      });

    // Two concurrent/sequential init requests with the same toolContract
    await Promise.all([
      sendToolTurn('init-1', 'First init prompt'),
      sendToolTurn('init-2', 'Second single-turn prompt'),
    ]);

    expect(receivedTexts).toHaveLength(2);
    expect(receivedTexts[0]).toContain(toolContract);
    expect(receivedTexts[0]).toContain('First init prompt');
    expect(receivedTexts[1]).toBe('Second single-turn prompt');

    // Blank reset clears lastToolContract; if a non-tool turn initializes first,
    // the next tool turn injects toolContract once, and subsequent turns skip it.
    await sendRpc(worker.ws, CommuteEvent.ContextReset, CommuteEvent.ContextResetResponse, {
      compactSummary: '',
      contextReloaded: false,
    });

    await sendToolTurn('plain-1', 'Warmup without tools', false);
    await sendToolTurn('tool-after-plain', 'Prompt with tools', true);
    await sendToolTurn('tool-repeat', 'Next prompt with same tools', true);

    expect(receivedTexts[2]).toBe('Warmup without tools');
    expect(receivedTexts[3]).toContain(toolContract);
    expect(receivedTexts[3]).toContain('Prompt with tools');
    expect(receivedTexts[4]).toBe('Next prompt with same tools');

    worker.ws.close();
  });

  it('auto-binds a fresh unbound tab on first workspace request and isolates it from other workspaces', async () => {
    const freshTab = await connectClient(port, { tabId: 901, host: 'chatgpt.com' });
    const receivedUuids: string[] = [];

    freshTab.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.WorkspaceBind) {
        freshTab.ws.send(
          JSON.stringify({
            type: CommuteEvent.WorkspaceBindResponse,
            data: { requestId: msg.data.requestId, ok: true, workspaceId: msg.data.workspaceId },
          })
        );
      } else if (msg.type === CommuteEvent.Chat) {
        receivedUuids.push(msg.data.uuid);
        freshTab.ws.send(JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'Bound OK' } }));
      }
    });

    const firstReply = await new Promise<string>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'ws-a-1', text: 'First ws_a turn', outputFormat: 'plain' } },
        (type, resp) => {
          if (type === 'stop') resolve(resp);
        },
        { workspaceId: 'ws_a', autoBindUnbound: true }
      );
    });

    expect(firstReply).toBe('Bound OK');
    expect(receivedUuids).toEqual(['ws-a-1']);
    expect(server.getConnectedTabs()[0].workspaceId).toBe('ws_a');

    // A request for a different workspace must NOT steal the tab now bound to ws_a
    const otherWorkspaceReply = await new Promise<string>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'ws-b-1', text: 'Should fail', outputFormat: 'plain' } },
        (type, resp) => {
          if (type === 'stop') resolve(resp);
        },
        { workspaceId: 'ws_b', autoBindUnbound: true }
      );
    });

    expect(otherWorkspaceReply).toContain("no browser tab bound to workspace 'ws_b'");
    expect(receivedUuids).toEqual(['ws-a-1']);

    freshTab.ws.close();
  });

  it('auto-assigns sole unclaimed workspace on Register, isolates projectContext, and protects sticky tabs from unidentified requests', async () => {
    await server.close();
    server = new WebSocketServer({
      port: 0,
      compactTargetChars: 1200,
      availableWorkspacesProvider: async () => ['ws_alpha', 'ws_beta'],
      projectContextProvider: async (workspaceId, excludeWorkspaceIds) =>
        workspaceId
          ? `[Project Context — Workspace: ${workspaceId}]`
          : `[Excluded: ${(excludeWorkspaceIds || []).join(',')}]`,
    });
    port = server.getListeningPort();

    // Tab 1 connects with 2 unclaimed workspaces -> stays pending until first ws_alpha request
    const tab1 = await connectClient(port, { tabId: 1001, host: 'chatgpt.com' });
    const tab1Register = tab1.messages.find((m) => m.type === CommuteEvent.RegisterResponse);
    expect(tab1Register?.data?.workspaceId).toBeUndefined();

    const tab1Seen: string[] = [];
    tab1.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.WorkspaceBind) {
        tab1.ws.send(
          JSON.stringify({
            type: CommuteEvent.WorkspaceBindResponse,
            data: { requestId: msg.data.requestId, ok: true, workspaceId: msg.data.workspaceId },
          })
        );
      } else if (msg.type === CommuteEvent.Chat) {
        tab1Seen.push(msg.data.text);
        tab1.ws.send(JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'Tab1 OK' } }));
      }
    });

    await new Promise<void>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'alpha-1', text: 'Work in alpha', outputFormat: 'plain' } },
        (type) => {
          if (type === 'stop') resolve();
        },
        { workspaceId: 'ws_alpha', autoBindUnbound: true }
      );
    });
    expect(tab1Seen[0]).toContain('[Project Context — Workspace: ws_alpha]');

    // Tab 2 connects -> ws_beta is now the sole unclaimed workspace -> auto-assigned on Register!
    const tab2 = await connectClient(port, { tabId: 1002, host: 'chatgpt.com' });
    const tab2Register = tab2.messages.find((m) => m.type === CommuteEvent.RegisterResponse);
    expect(tab2Register?.data?.workspaceId).toBe('ws_beta');

    const tab2Seen: string[] = [];
    tab2.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.Chat) {
        tab2Seen.push(msg.data.text);
        tab2.ws.send(JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'Tab2 OK' } }));
      }
    });

    await new Promise<void>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'beta-1', text: 'Work in beta', outputFormat: 'plain' } },
        (type) => {
          if (type === 'stop') resolve();
        },
        { workspaceId: 'ws_beta', autoBindUnbound: true }
      );
    });
    expect(tab2Seen[0]).toContain('[Project Context — Workspace: ws_beta]');
    expect(tab2Seen[0]).not.toContain('ws_alpha');

    // Tab 3 connects as unbound -> unidentified request must route to Tab 3, NOT sticky Tab 1 or Tab 2
    // Wait: both ws_alpha and ws_beta are claimed, so unclaimed is empty -> Tab 3 stays unbound
    const tab3 = await connectClient(port, { tabId: 1003, host: 'chatgpt.com' });
    const tab3Seen: string[] = [];
    tab3.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.Chat) {
        tab3Seen.push(msg.data.text);
        tab3.ws.send(JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'Tab3 OK' } }));
      }
    });

    await new Promise<void>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'unbound-1', text: 'Ad-hoc prompt', outputFormat: 'plain' } },
        (type) => {
          if (type === 'stop') resolve();
        }
      );
    });
    expect(tab3Seen).toHaveLength(1);
    expect(tab3Seen[0]).toContain('[Excluded: ws_alpha,ws_beta]');
    expect(tab1Seen).toHaveLength(1);
    expect(tab2Seen).toHaveLength(1);

    // User disconnect ContextReset with clearWorkspace clears Tab 1's workspace binding
    await sendRpc(tab1.ws, CommuteEvent.ContextReset, CommuteEvent.ContextResetResponse, {
      clearQueue: true,
      cancelHandoffs: true,
      clearWorkspace: true,
      compactSummary: '',
      contextReloaded: false,
    });
    const tab1Info = server.getConnectedTabs().find((t) => t.tabId === 1001);
    expect(tab1Info?.workspaceId).toBeUndefined();

    tab1.ws.close();
    tab2.ws.close();
    tab3.ws.close();
  });

  it('auto-binds an idle initialized unbound tab, sends WorkspaceBind with projectDir, and injects confirmed folder context', async () => {
    await server.close();
    const contextCalls: Array<{ workspaceId?: string; projectDir?: string }> = [];
    server = new WebSocketServer({
      port: 0,
      projectContextProvider: async (workspaceId, _excluded, projectDir) => {
        contextCalls.push({ workspaceId, projectDir });
        return projectDir
          ? `[Folder Context: ${workspaceId} @ ${projectDir}]`
          : workspaceId
            ? `[Workspace Context: ${workspaceId}]`
            : '';
      },
    });
    port = server.getListeningPort();

    const tab = await connectClient(port, { tabId: 1101, host: 'chatgpt.com' });
    const events: string[] = [];
    const seenTexts: string[] = [];
    let boundPayload: any;

    tab.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === CommuteEvent.WorkspaceBind) {
        events.push('bind');
        boundPayload = msg.data;
        tab.ws.send(
          JSON.stringify({
            type: CommuteEvent.WorkspaceBindResponse,
            data: {
              requestId: msg.data.requestId,
              ok: true,
              workspaceId: msg.data.workspaceId,
              projectDir: msg.data.projectDir,
            },
          })
        );
      } else if (msg.type === CommuteEvent.Chat) {
        events.push(`chat:${msg.data.uuid}`);
        seenTexts.push(msg.data.text);
        tab.ws.send(JSON.stringify({ type: 'stop', data: { uuid: msg.data.uuid, text: 'OK' } }));
      }
    });

    // First: unidentified request initializes the unbound tab
    await new Promise<void>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'init-1', text: 'Warmup', outputFormat: 'plain' } },
        (type) => {
          if (type === 'stop') resolve();
        }
      );
    });
    expect(server.getConnectedTabs()[0].contextInitialized).toBe(true);

    // Second: workspace request with confirmed projectDir binds that idle unbound tab, resets context, and awaits WorkspaceBind ack
    await new Promise<void>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'ws-1', text: 'Explain routes', outputFormat: 'plain' } },
        (type) => {
          if (type === 'stop') resolve();
        },
        {
          workspaceId: 'mighty_note_backend',
          projectDir: '/tmp/mighty-note-backend',
          autoBindUnbound: true,
        }
      );
    });

    expect(boundPayload).toMatchObject({
      workspaceId: 'mighty_note_backend',
      projectDir: '/tmp/mighty-note-backend',
    });
    expect(events.indexOf('bind')).toBeLessThan(events.indexOf('chat:ws-1'));
    expect(seenTexts[1]).toContain('[Folder Context: mighty_note_backend @ /tmp/mighty-note-backend]');
    expect(server.getConnectedTabs()[0].workspaceId).toBe('mighty_note_backend');
    expect(server.getConnectedTabs()[0].projectDir).toBe('/tmp/mighty-note-backend');
    expect(contextCalls[contextCalls.length - 1]).toEqual({
      workspaceId: 'mighty_note_backend',
      projectDir: '/tmp/mighty-note-backend',
    });

    // Third: request for a different workspace must NOT steal the bound tab
    let otherError = '';
    await new Promise<void>((resolve) => {
      server.sendRequest(
        { type: CommuteEvent.Chat, data: { uuid: 'other-1', text: 'Other ws', outputFormat: 'plain' } },
        (type, text) => {
          if (type === 'stop') {
            otherError = text;
            resolve();
          }
        },
        { workspaceId: 'other_project', autoBindUnbound: true }
      );
    });
    expect(otherError).toContain("no browser tab bound to workspace 'other_project'");

    tab.ws.close();
  });
});
