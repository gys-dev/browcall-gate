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
});
