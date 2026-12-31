import { createHash } from 'crypto';
import WebSocket from 'ws';
import { BridgeConfig, GatewayWsMessage, McpTool } from '../types';
import { DiffTracker } from './diff-tracker';
import { LocalMcpProcessManager } from './mcp-process';

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

function computeToolsHash(tools: McpTool[]): string {
  const normalized = tools
    .map((t) => ({
      name: t.name,
      description: t.description || '',
      inputSchema: canonicalizeValue(t.inputSchema || { type: 'object', properties: {} }),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export class GatewayClient {
  private ws: WebSocket | null = null;
  private config: BridgeConfig;
  private processManager: LocalMcpProcessManager;
  private contextRefresher?: () => string;
  private diffTracker: DiffTracker;
  private connectionId: string | null = null;
  private tools: McpTool[] = [];
  private isConnected = false;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(
    config: BridgeConfig,
    processManager: LocalMcpProcessManager,
    contextRefresher?: () => string
  ) {
    this.config = config;
    this.processManager = processManager;
    this.contextRefresher = contextRefresher;
    this.diffTracker = new DiffTracker({
      bridgeId: config.bridgeId,
      workspaceId: config.workspaceId,
      projectDir: config.projectDir || process.cwd(),
    });
  }

  /**
   * Connect outbound to Gateway WebSocket
   */
  public connect(tools: McpTool[]): void {
    this.tools = tools;
    this.processManager.setOnToolsChanged((updatedTools) => {
      this.sendToolsUpdate(updatedTools);
    });
    this.initWebSocket();
  }

  public sendToolsUpdate(tools: McpTool[]): void {
    this.tools = tools;
    if (!this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const updateMsg: GatewayWsMessage = {
      type: 'tools_update',
      bridgeId: this.config.bridgeId,
      payload: {
        tools,
      },
    };
    console.log(
      `[GatewayClient] Sending tools_update for bridgeId '${this.config.bridgeId}' (${tools.length} tools)`
    );
    this.ws.send(JSON.stringify(updateMsg));
  }

  private initWebSocket(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }

    console.log(`[GatewayClient] Connecting outbound to Gateway at ${this.config.gatewayUrl}...`);
    const gatewayToken = process.env.BROWCALL_GATEWAY_TOKEN;
    const wsOptions = gatewayToken
      ? { headers: { 'x-gateway-token': gatewayToken } }
      : undefined;
    this.ws = new WebSocket(this.config.gatewayUrl, wsOptions);

    this.ws.on('open', () => {
      this.isConnected = true;
      console.log(`[GatewayClient] Connected to Gateway! Registering bridgeId '${this.config.bridgeId}' (Workspace ID: '${this.config.workspaceId}')...`);

      const freshContext = this.contextRefresher ? this.contextRefresher() : this.config.projectContext;
      if (freshContext) {
        this.config.projectContext = freshContext;
      }

      const latestTools = this.processManager.getAllTools();
      if (latestTools.length > 0) {
        this.tools = latestTools;
      }

      // Send register message to Gateway
      const regMsg: GatewayWsMessage = {
        type: 'register',
        bridgeId: this.config.bridgeId,
        payload: {
          workspaceId: this.config.workspaceId,
          clientName: this.config.clientName || 'Local MCP Bridge',
          projectDir: this.config.projectDir,
          projectContext: this.config.projectContext,
          authToken: gatewayToken,
          tools: this.tools,
        },
      };
      this.ws?.send(JSON.stringify(regMsg));
    });

    this.ws.on('message', async (data: Buffer | string) => {
      try {
        const msg = JSON.parse(data.toString()) as GatewayWsMessage;

        if (msg.type === 'registered' && msg.connectionId) {
          this.connectionId = msg.connectionId;
          return;
        }

        if (msg.type === 'request' && msg.requestId && msg.payload) {
          console.log(
            `[GatewayClient] Received forwarded request '${msg.payload.method}' (Req ID: ${msg.requestId})`
          );

          // Capture file snapshot before mutating tool runs (non-blocking, no approval gate)
          const diffSnapshot = this.diffTracker.captureBefore(msg.payload);
          let responsePayload;
          try {
            // Handle request with local MCP servers
            responsePayload = await this.processManager.handleForwardedRequest(msg.payload);

            // Send correlated response back over WebSocket to Gateway immediately
            const responseMsg: GatewayWsMessage = {
              type: 'response',
              requestId: msg.requestId,
              bridgeId: this.config.bridgeId,
              payload: responsePayload,
            };
            this.ws?.send(JSON.stringify(responseMsg));

            // Emit compact diff events after response and release snapshot RAM
            const diffEvents = this.diffTracker.captureAfter(
              diffSnapshot,
              responsePayload,
              this.connectionId || this.config.bridgeId
            );
            for (const event of diffEvents) {
              const diffMsg: GatewayWsMessage = {
                type: 'diff_event',
                bridgeId: this.config.bridgeId,
                connectionId: this.connectionId || undefined,
                payload: event,
              };
              this.ws?.send(JSON.stringify(diffMsg));
            }
          } finally {
            // Ensure snapshot references are always cleared if an unexpected error occurs
            if (diffSnapshot) {
              for (const file of diffSnapshot.files) {
                file.oldContent = null;
              }
              diffSnapshot.files.length = 0;
            }
          }
          return;
        }

        if (msg.type === 'refresh_context') {
          const updatedContext = this.contextRefresher
            ? this.contextRefresher()
            : this.config.projectContext || '';
          this.config.projectContext = updatedContext;
          this.ws?.send(
            JSON.stringify({
              type: 'context_updated',
              requestId: msg.requestId,
              bridgeId: this.config.bridgeId,
              payload: {
                workspaceId: this.config.workspaceId,
                projectContext: updatedContext,
              },
            })
          );
          return;
        }

        if (msg.type === 'refresh_tools') {
          console.log(`[GatewayClient] Received refresh_tools request from Gateway`);
          const updatedTools = await this.processManager.refreshAllTools();
          this.sendToolsUpdate(updatedTools);
          return;
        }

        if (msg.type === 'ping') {
          const latestTools = this.processManager.getAllTools();
          const toolsForHash = latestTools.length > 0 ? latestTools : this.tools;
          const pongMsg: GatewayWsMessage = {
            type: 'pong',
            requestId: msg.requestId,
            bridgeId: this.config.bridgeId,
            payload: {
              timestamp: msg.payload?.timestamp,
              toolsCount: toolsForHash.length,
              toolsHash: computeToolsHash(toolsForHash),
            },
          };
          this.ws?.send(JSON.stringify(pongMsg));
        }
      } catch (err: any) {
        console.error('[GatewayClient] Error processing Gateway message:', err?.message || err);
      }
    });

    this.ws.on('close', () => {
      this.isConnected = false;
      console.warn('[GatewayClient] Disconnected from Gateway. Scheduling reconnect in 5s...');
      this.scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      console.error('[GatewayClient] WebSocket connection error:', err.message || err);
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.initWebSocket();
    }, 5000);
  }

  public disconnect(): void {
    this.processManager.setOnToolsChanged(undefined);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
    }
  }
}
