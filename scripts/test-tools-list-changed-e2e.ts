import assert from 'assert';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { startGateway } from '../apps/mcp-gateway/src/main';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCount(
  getCount: () => number,
  expected: number,
  label: string,
  timeoutMs = 5000
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (getCount() >= expected) return;
    await wait(50);
  }
  throw new Error(`Timed out waiting for ${label} (expected >= ${expected}, got ${getCount()})`);
}

function connectMockBridge(
  wsUrl: string,
  bridgeId: string,
  workspaceId: string,
  initialTools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>
): Promise<{
  ws: WebSocket;
  receivedRefresh: () => number;
  sendToolsUpdate: (tools: typeof initialTools) => void;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let refreshCount = 0;

    ws.on('error', reject);
    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'register',
          bridgeId,
          payload: {
            workspaceId,
            clientName: `${bridgeId} Mock`,
            tools: initialTools,
          },
        })
      );
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'ping') {
        ws.send(
          JSON.stringify({
            type: 'pong',
            requestId: msg.requestId,
            bridgeId,
            payload: { timestamp: msg.payload?.timestamp },
          })
        );
        return;
      }
      if (msg.type === 'refresh_tools') {
        refreshCount += 1;
        return;
      }
      if (msg.type === 'registered') {
        resolve({
          ws,
          receivedRefresh: () => refreshCount,
          sendToolsUpdate: (tools) => {
            ws.send(
              JSON.stringify({
                type: 'tools_update',
                bridgeId,
                payload: { tools },
              })
            );
          },
          close: () =>
            new Promise<void>((resClose) => {
              if (ws.readyState === WebSocket.CLOSED) {
                resClose();
                return;
              }
              ws.once('close', () => resClose());
              ws.close();
            }),
        });
      }
    });
  });
}

async function run() {
  const httpPort = 18767;
  const wsPort = 18768;
  const { server, wss } = startGateway(httpPort, wsPort, {
    intervalMs: 120,
    maxMissedPongs: 2,
    toolsPollIntervalMs: 60_000,
  });

  const globalSseClient = new Client({ name: 'e2e-global-sse', version: '1.0.0' });
  const wsSseClient = new Client({ name: 'e2e-ws-sse', version: '1.0.0' });
  const streamableClient = new Client({ name: 'e2e-streamable', version: '1.0.0' });

  let globalSseNotifs = 0;
  let wsSseNotifs = 0;
  let streamableNotifs = 0;

  globalSseClient.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    globalSseNotifs += 1;
  });
  wsSseClient.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    wsSseNotifs += 1;
  });
  streamableClient.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    streamableNotifs += 1;
  });

  try {
    // Wait briefly for servers to bind
    await wait(200);

    // 1. Connect clients to stable provider URLs
    const globalSseTransport = new SSEClientTransport(new URL(`http://127.0.0.1:${httpPort}/sse`));
    await globalSseClient.connect(globalSseTransport);
    assert.strictEqual(
      globalSseClient.getServerCapabilities()?.tools?.listChanged,
      true,
      'SSE server must advertise tools.listChanged: true'
    );

    const wsSseTransport = new SSEClientTransport(
      new URL(`http://127.0.0.1:${httpPort}/sse?workspaceId=ws_one`)
    );
    await wsSseClient.connect(wsSseTransport);

    const streamableTransport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${httpPort}/mcp`)
    );
    await streamableClient.connect(streamableTransport);
    assert.strictEqual(
      streamableClient.getServerCapabilities()?.tools?.listChanged,
      true,
      'Streamable HTTP server must advertise tools.listChanged: true'
    );

    // 2. Register bridge for ws_one -> both global SSE, ws_one SSE, and Streamable HTTP notified
    const bridgeOne = await connectMockBridge(
      `ws://127.0.0.1:${wsPort}`,
      'bridge_one',
      'ws_one',
      [
        {
          name: 'alpha_tool',
          description: 'Alpha v1',
          inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        },
      ]
    );

    await waitForCount(() => globalSseNotifs, 1, 'global SSE register notification');
    await waitForCount(() => wsSseNotifs, 1, 'ws_one SSE register notification');
    await waitForCount(() => streamableNotifs, 1, 'streamable register notification');

    const initialList = await globalSseClient.listTools();
    assert(initialList.tools.some((t) => t.name === 'alpha_tool'), 'alpha_tool should be listed');

    // 3. Duplicate tools_update with identical definitions must NOT emit notification
    const prevGlobal = globalSseNotifs;
    bridgeOne.sendToolsUpdate([
      {
        name: 'alpha_tool',
        description: 'Alpha v1',
        inputSchema: { properties: { q: { type: 'string' } }, type: 'object' },
      },
    ]);
    await wait(350);
    assert.strictEqual(globalSseNotifs, prevGlobal, 'No-op tools_update must be suppressed');

    // 4. Add a new dynamic tool & update schema -> triggers notification and client rediscovery
    bridgeOne.sendToolsUpdate([
      {
        name: 'alpha_tool',
        description: 'Alpha v2',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      },
      {
        name: 'new_dynamic_tool',
        description: 'Added dynamically',
        inputSchema: { type: 'object', properties: {} },
      },
    ]);
    await waitForCount(() => globalSseNotifs, prevGlobal + 1, 'global SSE update notification');
    await waitForCount(() => wsSseNotifs, 2, 'ws_one SSE update notification');

    const updatedList = await globalSseClient.listTools();
    assert(
      updatedList.tools.some((t) => t.name === 'new_dynamic_tool'),
      'new_dynamic_tool should be rediscovered via tools/list'
    );
    assert.strictEqual(
      updatedList.tools.find((t) => t.name === 'alpha_tool')?.description,
      'Alpha v2'
    );

    // 5. Register a bridge for a DIFFERENT workspace (ws_two) -> global gets notified, ws_one does NOT
    const prevWsOne = wsSseNotifs;
    const bridgeTwo = await connectMockBridge(
      `ws://127.0.0.1:${wsPort}`,
      'bridge_two',
      'ws_two',
      [
        {
          name: 'beta_tool',
          description: 'Beta',
          inputSchema: { type: 'object', properties: {} },
        },
      ]
    );
    await waitForCount(() => globalSseNotifs, prevGlobal + 2, 'global SSE ws_two notification');
    await wait(250);
    assert.strictEqual(
      wsSseNotifs,
      prevWsOne,
      'Workspace-scoped session (ws_one) must not receive ws_two tool changes'
    );

    // 6. Manual POST /bridges/refresh-tools targets matching workspace bridge
    const refreshResp = await fetch(`http://127.0.0.1:${httpPort}/bridges/refresh-tools?workspaceId=ws_one`, {
      method: 'POST',
    });
    const refreshJson = (await refreshResp.json()) as { ok: boolean; notifiedBridges: number };
    assert.strictEqual(refreshJson.ok, true);
    assert.strictEqual(refreshJson.notifiedBridges, 1);
    await waitForCount(() => bridgeOne.receivedRefresh(), 1, 'bridge_one refresh_tools');
    assert.strictEqual(bridgeTwo.receivedRefresh(), 0, 'bridge_two must not be refreshed for ws_one');

    // 7. Disconnect bridge_one -> notification fires and tools disappear
    const beforeRemove = globalSseNotifs;
    await bridgeOne.close();
    await waitForCount(() => globalSseNotifs, beforeRemove + 1, 'global SSE disconnect notification');
    const afterRemoveList = await globalSseClient.listTools();
    assert(
      !afterRemoveList.tools.some((t) => t.name === 'new_dynamic_tool'),
      'Removed bridge tools must disappear on rediscovery'
    );

    // 8. Check /health telemetry
    const healthResp = await fetch(`http://127.0.0.1:${httpPort}/health`);
    const health = (await healthResp.json()) as {
      activeSessionsCount: number;
      toolsListChangedCount: number;
      bridges: Array<{ bridgeId: string; healthStatus?: string; latencyMs?: number }>;
    };
    assert.strictEqual(health.activeSessionsCount, 3);
    assert(health.toolsListChangedCount >= 4, 'health should track broadcast notifications');

    // 9. Verify gateway ping/pong drift detection auto-triggers refresh_tools & removes stale bridges
    await bridgeTwo.close();
    const driftedBridge = await new Promise<{
      close: () => Promise<void>;
      gotRefresh: () => number;
    }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}`);
      let gotRefresh = 0;
      let respondToPing = true;
      let sentDriftUpdate = false;
      const baseTools = [
        { name: 'hc_tool', description: 'Initial', inputSchema: { type: 'object', properties: {} } },
      ];
      ws.on('error', reject);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'register',
            bridgeId: 'hc_bridge',
            payload: { workspaceId: 'ws_hc', tools: baseTools },
          })
        );
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'registered') {
          resolve({
            gotRefresh: () => gotRefresh,
            close: () =>
              new Promise<void>((resClose) => {
                if (ws.readyState === WebSocket.CLOSED) return resClose();
                ws.once('close', () => resClose());
                ws.close();
              }),
          });
        } else if (msg.type === 'ping' && respondToPing) {
          ws.send(
            JSON.stringify({
              type: 'pong',
              requestId: msg.requestId,
              bridgeId: 'hc_bridge',
              payload: {
                timestamp: msg.payload?.timestamp,
                toolsHash: sentDriftUpdate ? undefined : 'drifted-hash-value',
              },
            })
          );
        } else if (msg.type === 'refresh_tools') {
          gotRefresh += 1;
          if (!sentDriftUpdate) {
            sentDriftUpdate = true;
            ws.send(
              JSON.stringify({
                type: 'tools_update',
                bridgeId: 'hc_bridge',
                payload: {
                  tools: [
                    ...baseTools,
                    { name: 'hc_added_via_pong', description: 'From drift', inputSchema: { type: 'object', properties: {} } },
                  ],
                },
              })
            );
            // Stop answering pings so gateway evicts this bridge as stale
            respondToPing = false;
          }
        }
      });
    });

    await waitForCount(() => driftedBridge.gotRefresh(), 1, 'drift-triggered refresh_tools', 3000);
    await wait(300);
    const driftList = await globalSseClient.listTools();
    assert(
      driftList.tools.some((t) => t.name === 'hc_added_via_pong'),
      'pong toolsHash drift should auto-trigger tools_update and rediscovery'
    );

    // Wait for missed pongs to evict the silent bridge automatically
    await waitForCount(
      () => (driftedBridge.gotRefresh() >= 1 ? 1 : 0),
      1,
      'stale bridge setup',
      1000
    );
    const startEvict = Date.now();
    let evicted = false;
    while (Date.now() - startEvict < 3000) {
      const h = (await (await fetch(`http://127.0.0.1:${httpPort}/health`)).json()) as {
        activeBridgesCount: number;
      };
      if (h.activeBridgesCount === 0) {
        evicted = true;
        break;
      }
      await wait(80);
    }
    assert(evicted, 'Silent bridge should be evicted after maxMissedPongs');
    await wait(250);
    const postEvictList = await globalSseClient.listTools();
    assert(
      !postEvictList.tools.some((t) => t.name === 'hc_added_via_pong'),
      'Evicted bridge tools must disappear after stale removal'
    );
    await driftedBridge.close();

    console.log('✅ E2E passed: dynamic tools discovery + notifications/tools/list_changed + health checks verified!', {
      globalSseNotifs,
      wsSseNotifs,
      streamableNotifs,
      toolsListChangedCount: health.toolsListChangedCount,
      evicted,
    });
  } finally {
    await globalSseClient.close().catch(() => undefined);
    await wsSseClient.close().catch(() => undefined);
    await streamableClient.close().catch(() => undefined);
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

run().catch((err) => {
  console.error('❌ E2E failed:', err);
  process.exit(1);
});
