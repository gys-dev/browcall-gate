import { createHash } from 'crypto';
import WebSocket from 'ws';
import {
  LocalBridgeConnection,
  GatewayWsMessage,
  McpTool,
  McpResource,
  McpPrompt,
  JsonRpcRequest,
  JsonRpcResponse,
} from '../types';

export type ToolsChangedReason = 'bridge_registered' | 'bridge_removed' | 'tools_updated';

export interface ToolsChangedEvent {
  reason: ToolsChangedReason;
  scope: 'global' | 'workspace';
  workspaceId?: string;
  bridgeId: string;
  connectionId: string;
  toolsHash: string;
  toolsCount: number;
  timestamp: string;
}

export interface HealthCheckOptions {
  intervalMs?: number;
  maxMissedPongs?: number;
  toolsPollIntervalMs?: number;
}

const GLOBAL_TOOLS_SCOPE = '__all__';
const DEFAULT_HEALTH_INTERVAL_MS = 15_000;
const DEFAULT_MAX_MISSED_PONGS = 2;
const DEFAULT_TOOLS_POLL_INTERVAL_MS = 60_000;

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

export function computeToolsFingerprint(tools: McpTool[]): string {
  const normalized = tools
    .map((t) => ({
      name: t.name,
      description: t.description || '',
      inputSchema: canonicalizeValue(t.inputSchema || { type: 'object', properties: {} }),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

interface PendingRequest {
  resolve: (response: JsonRpcResponse) => void;
  reject: (error: Error) => void;
  timeoutTimer: NodeJS.Timeout;
}

export class BridgeManager {
  private connections = new Map<string, LocalBridgeConnection>();
  private pendingRequests = new Map<string | number, PendingRequest>();
  private lastToolsHashByScope = new Map<string, string>();
  private toolsChangedListeners = new Set<(event: ToolsChangedEvent) => void>();
  private healthTimer: NodeJS.Timeout | null = null;
  private maxMissedPongs = DEFAULT_MAX_MISSED_PONGS;
  private toolsPollIntervalMs = DEFAULT_TOOLS_POLL_INTERVAL_MS;
  private lastToolsPollAt = 0;

  public startHealthCheckLoop(options: HealthCheckOptions = {}): void {
    this.stopHealthCheckLoop();
    const intervalMs =
      options.intervalMs ??
      (process.env.GATEWAY_HEALTH_INTERVAL_MS
        ? Number(process.env.GATEWAY_HEALTH_INTERVAL_MS)
        : DEFAULT_HEALTH_INTERVAL_MS);
    this.maxMissedPongs =
      options.maxMissedPongs ??
      (process.env.GATEWAY_MAX_MISSED_PONGS
        ? Number(process.env.GATEWAY_MAX_MISSED_PONGS)
        : DEFAULT_MAX_MISSED_PONGS);
    this.toolsPollIntervalMs =
      options.toolsPollIntervalMs ??
      (process.env.GATEWAY_TOOLS_POLL_INTERVAL_MS
        ? Number(process.env.GATEWAY_TOOLS_POLL_INTERVAL_MS)
        : DEFAULT_TOOLS_POLL_INTERVAL_MS);

    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      return;
    }

    this.lastToolsPollAt = Date.now();
    this.healthTimer = setInterval(() => {
      this.runHealthCheckTick();
    }, intervalMs);
    this.healthTimer.unref?.();
  }

  public stopHealthCheckLoop(): void {
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  public runHealthCheckTick(): void {
    const now = Date.now();
    const shouldPollTools =
      this.toolsPollIntervalMs > 0 && now - this.lastToolsPollAt >= this.toolsPollIntervalMs;
    if (shouldPollTools) {
      this.lastToolsPollAt = now;
    }

    for (const conn of Array.from(this.connections.values())) {
      if (conn.ws.readyState !== WebSocket.OPEN) {
        conn.healthStatus = 'stale';
        this.removeConnection(conn.connectionId);
        continue;
      }

      const nextMissed = (conn.missedPongs || 0) + 1;
      if (nextMissed > this.maxMissedPongs) {
        console.warn(
          `[BridgeManager] Bridge '${conn.bridgeId}' (${conn.connectionId}) missed ${nextMissed - 1} pongs; terminating stale connection`
        );
        conn.healthStatus = 'stale';
        try {
          conn.ws.terminate();
        } catch {
          // ignore termination error
        }
        this.removeConnection(conn.connectionId);
        continue;
      }

      conn.missedPongs = nextMissed;
      conn.healthStatus = nextMissed >= 2 ? 'degraded' : conn.healthStatus || 'healthy';
      conn.lastPingAt = new Date(now);

      try {
        const pingMsg: GatewayWsMessage = {
          type: 'ping',
          requestId: `ping-${now}-${Math.random().toString(36).substring(2, 6)}`,
          bridgeId: conn.bridgeId,
          payload: { timestamp: now },
        };
        conn.ws.send(JSON.stringify(pingMsg));
      } catch {
        conn.healthStatus = 'stale';
        this.removeConnection(conn.connectionId);
        continue;
      }

      if (shouldPollTools) {
        this.requestToolsRefreshForConnection(conn);
      }
    }
  }

  public handleBridgePong(connectionId: string, msg?: GatewayWsMessage): void {
    const conn = this.connections.get(connectionId);
    if (!conn) return;

    const now = Date.now();
    const wasDegraded = conn.healthStatus === 'degraded' || (conn.missedPongs || 0) > 1;
    conn.lastSeen = new Date(now);
    conn.lastPongAt = new Date(now);
    conn.missedPongs = 0;
    conn.healthStatus = 'healthy';

    const sentAt =
      typeof msg?.payload?.timestamp === 'number'
        ? msg.payload.timestamp
        : conn.lastPingAt?.getTime();
    if (typeof sentAt === 'number' && sentAt <= now) {
      conn.latencyMs = now - sentAt;
    }

    // If bridge reports a tools list or mismatched toolsHash on pong, auto-refresh tools
    if (Array.isArray(msg?.payload?.tools)) {
      this.updateBridgeTools(conn.connectionId, msg!.payload.tools);
      return;
    }

    const remoteHash =
      typeof msg?.payload?.toolsHash === 'string' && msg.payload.toolsHash.trim()
        ? msg.payload.toolsHash.trim()
        : undefined;
    const hashMismatch = Boolean(remoteHash && conn.toolsHash && remoteHash !== conn.toolsHash);

    if (wasDegraded || hashMismatch) {
      console.log(
        `[BridgeManager] Triggering auto tool refresh for '${conn.bridgeId}' (${conn.connectionId}) reason=${
          hashMismatch ? 'tools_hash_drift' : 'recovered_from_degraded'
        }`
      );
      this.requestToolsRefreshForConnection(conn);
    }
  }

  private requestToolsRefreshForConnection(conn: LocalBridgeConnection): boolean {
    if (conn.ws.readyState !== WebSocket.OPEN) return false;
    try {
      const msg: GatewayWsMessage = {
        type: 'refresh_tools',
        bridgeId: conn.bridgeId,
      };
      conn.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  public subscribeToolsChanged(listener: (event: ToolsChangedEvent) => void): () => void {
    this.toolsChangedListeners.add(listener);
    return () => {
      this.toolsChangedListeners.delete(listener);
    };
  }

  private emitToolsChanged(event: ToolsChangedEvent): void {
    for (const listener of this.toolsChangedListeners) {
      try {
        listener(event);
      } catch (err) {
        console.warn('[BridgeManager] Error in toolsChanged listener:', err);
      }
    }
  }

  private checkAndNotifyToolsChanged(reason: ToolsChangedReason, conn: LocalBridgeConnection): void {
    const now = new Date().toISOString();

    const globalTools = this.getAggregatedTools();
    const globalHash = computeToolsFingerprint(globalTools);
    const prevGlobalHash = this.lastToolsHashByScope.get(GLOBAL_TOOLS_SCOPE);
    if (globalHash !== prevGlobalHash) {
      this.lastToolsHashByScope.set(GLOBAL_TOOLS_SCOPE, globalHash);
      this.emitToolsChanged({
        reason,
        scope: 'global',
        bridgeId: conn.bridgeId,
        connectionId: conn.connectionId,
        toolsHash: globalHash,
        toolsCount: globalTools.length,
        timestamp: now,
      });
    }

    if (conn.workspaceId) {
      const wsTools = this.getAggregatedTools(conn.workspaceId);
      const wsHash = computeToolsFingerprint(wsTools);
      const prevWsHash = this.lastToolsHashByScope.get(conn.workspaceId);
      if (wsHash !== prevWsHash) {
        this.lastToolsHashByScope.set(conn.workspaceId, wsHash);
        this.emitToolsChanged({
          reason,
          scope: 'workspace',
          workspaceId: conn.workspaceId,
          bridgeId: conn.bridgeId,
          connectionId: conn.connectionId,
          toolsHash: wsHash,
          toolsCount: wsTools.length,
          timestamp: now,
        });
      }
    }
  }

  /**
   * Ask matching connected bridges to re-query tools/list on their local stdio MCP servers
   * and push updated tool definitions back via tools_update.
   */
  public requestToolsRefresh(workspaceId?: string): number {
    let sent = 0;
    for (const conn of this.connections.values()) {
      if (workspaceId && conn.workspaceId !== workspaceId) continue;
      if (this.requestToolsRefreshForConnection(conn)) {
        sent += 1;
      }
    }
    return sent;
  }

  /**
   * Register a new Local MCP Bridge connection
   */
  public registerConnection(
    ws: WebSocket,
    bridgeId: string,
    clientName?: string,
    tools: McpTool[] = [],
    resources: McpResource[] = [],
    prompts: McpPrompt[] = [],
    workspaceId?: string,
    projectDir?: string,
    projectContext?: string
  ): LocalBridgeConnection {
    const connectionId = `${bridgeId}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const connection: LocalBridgeConnection = {
      connectionId,
      bridgeId,
      workspaceId,
      projectDir,
      projectContext,
      ws,
      connectedAt: new Date(),
      clientName: clientName || 'Local MCP Bridge',
      tools,
      toolsHash: computeToolsFingerprint(tools),
      resources,
      prompts,
      lastSeen: new Date(),
      missedPongs: 0,
      healthStatus: 'healthy',
    };

    this.connections.set(connectionId, connection);
    console.log(
      `[BridgeManager] Registered bridge: ${bridgeId} (Connection ID: ${connectionId}, Tools: ${tools.length})`
    );
    this.checkAndNotifyToolsChanged('bridge_registered', connection);
    return connection;
  }

  /**
   * Remove a connection
   */
  public removeConnection(connectionId: string): void {
    const conn = this.connections.get(connectionId);
    if (conn) {
      console.log(`[BridgeManager] Removing bridge connection: ${conn.bridgeId} (${connectionId})`);
      this.connections.delete(connectionId);
      this.checkAndNotifyToolsChanged('bridge_removed', conn);
    }
  }

  /**
   * Get active connection by connectionId or bridgeId (or returns the default/first available if not specified)
   */
  public getBridge(id?: string): LocalBridgeConnection | undefined {
    if (id) {
      // Direct match by connectionId
      const byConnId = this.connections.get(id);
      if (byConnId) return byConnId;

      // Match by bridgeId
      for (const conn of this.connections.values()) {
        if (conn.bridgeId === id) {
          return conn;
        }
      }
    }
    // Return first active bridge if no specific ID requested
    const active = Array.from(this.connections.values());
    return active.length > 0 ? active[0] : undefined;
  }

  /**
   * Get active connection by workspaceId
   */
  public getBridgeByWorkspace(workspaceId: string): LocalBridgeConnection | undefined {
    for (const conn of this.connections.values()) {
      if (conn.workspaceId === workspaceId) {
        return conn;
      }
    }
    return undefined;
  }

  /**
   * Get all active bridges
   */
  public getAllBridges(): LocalBridgeConnection[] {
    return Array.from(this.connections.values());
  }

  /**
   * Aggregate tools across all connected bridges, merging tools per project/bridge
   */
  public getAggregatedTools(workspaceId?: string): McpTool[] {
    const activeBridges = Array.from(this.connections.values()).filter(
      (bridge) => !workspaceId || bridge.workspaceId === workspaceId
    );
    const toolNameCounts = new Map<string, number>();

    for (const bridge of activeBridges) {
      for (const t of bridge.tools) {
        toolNameCounts.set(t.name, (toolNameCounts.get(t.name) || 0) + 1);
      }
    }

    const aggregated: McpTool[] = [];
    const seenNames = new Set<string>();

    for (const bridge of activeBridges) {
      for (const t of bridge.tools) {
        const count = toolNameCounts.get(t.name) || 1;
        let displayName = t.name;

        // Disambiguate tools with identical names across bridges
        if (count > 1) {
          const primaryPrefix = bridge.workspaceId || bridge.bridgeId;
          displayName = `${primaryPrefix}__${t.name}`;
          if (seenNames.has(displayName)) {
            displayName = `${bridge.connectionId}__${t.name}`;
          }
        }
        seenNames.add(displayName);

        aggregated.push({
          ...t,
          name: displayName,
          serverName: t.serverName || bridge.workspaceId || bridge.bridgeId,
          description:
            count > 1
              ? `[Workspace/Bridge: ${bridge.workspaceId || bridge.clientName || bridge.bridgeId}] ${t.description || ''}`
              : t.description,
        });
      }
    }
    return aggregated;
  }

  /**
   * Aggregate resources across all connected bridges
   */
  public getAggregatedResources(workspaceId?: string): McpResource[] {
    const aggregated: McpResource[] = [];
    for (const bridge of this.connections.values()) {
      if (workspaceId && bridge.workspaceId !== workspaceId) continue;
      (bridge.resources || []).forEach((r) => {
        aggregated.push({
          ...r,
          serverName: r.serverName || bridge.workspaceId || bridge.bridgeId,
        });
      });
    }
    return aggregated;
  }

  /**
   * Aggregate prompts across all connected bridges
   */
  public getAggregatedPrompts(workspaceId?: string): McpPrompt[] {
    const aggregated: McpPrompt[] = [];
    for (const bridge of this.connections.values()) {
      if (workspaceId && bridge.workspaceId !== workspaceId) continue;
      (bridge.prompts || []).forEach((p) => {
        aggregated.push({
          ...p,
          serverName: p.serverName || bridge.workspaceId || bridge.bridgeId,
        });
      });
    }
    return aggregated;
  }

  /**
   * Update tools list for a connection
   */
  public updateBridgeTools(identifier: string, tools: McpTool[]): void {
    let conn = this.connections.get(identifier);
    if (!conn) {
      conn = this.getBridge(identifier);
    }
    if (conn) {
      conn.tools = tools;
      conn.toolsHash = computeToolsFingerprint(tools);
      conn.lastSeen = new Date();
      console.log(
        `[BridgeManager] Updated tools for bridge ${conn.bridgeId} (${conn.connectionId}): ${tools.length} tools`
      );
      this.checkAndNotifyToolsChanged('tools_updated', conn);
    }
  }

  /**
   * Forward a JSON-RPC request to a Local MCP Bridge and wait for correlated response.
   * Dynamically distributes requests to the target bridge socket based on prefix or tool ownership.
   */
  public async forwardRequest(
    request: JsonRpcRequest,
    targetBridgeId?: string,
    timeoutMs = 30000,
    targetWorkspaceId?: string
  ): Promise<JsonRpcResponse> {
    let targetBridge: LocalBridgeConnection | undefined;

    const clonedParams = request.params ? { ...request.params } : undefined;

    // 1. Check explicit workspace or bridge target
    if (targetWorkspaceId && clonedParams && request.method === 'tools/call') {
      const toolName = typeof clonedParams.name === 'string' ? clonedParams.name : '';
      targetBridge = Array.from(this.connections.values()).find(
        (conn) =>
          conn.workspaceId === targetWorkspaceId &&
          (conn.tools.some((tool) => tool.name === toolName) ||
            toolName.startsWith(`${conn.bridgeId}__`) ||
            (conn.workspaceId && toolName.startsWith(`${conn.workspaceId}__`)))
      );
      if (targetBridge) {
        if (targetBridge.workspaceId && toolName.startsWith(`${targetBridge.workspaceId}__`)) {
          clonedParams.name = toolName.slice(`${targetBridge.workspaceId}__`.length);
        } else if (toolName.startsWith(`${targetBridge.bridgeId}__`)) {
          clonedParams.name = toolName.slice(`${targetBridge.bridgeId}__`.length);
        }
      }
    }
    if (!targetBridge && targetWorkspaceId) {
      targetBridge = this.getBridgeByWorkspace(targetWorkspaceId);
    }
    if (!targetBridge && targetBridgeId && !targetWorkspaceId) {
      targetBridge = this.getBridge(targetBridgeId);
    }

    // 2. Smart routing based on method and payload matching
    if (!targetBridge && targetWorkspaceId) {
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32001,
          message: `No active bridge connection found for workspace '${targetWorkspaceId}'`,
        },
      };
    }
    if (!targetBridge && clonedParams) {
      if (request.method === 'tools/call' && typeof clonedParams.name === 'string') {
        const rawName = clonedParams.name;

        // Check if rawName has a workspaceId__, bridgeId__, or connectionId__ prefix
        for (const conn of this.connections.values()) {
          const prefixWsId = conn.workspaceId ? `${conn.workspaceId}__` : null;
          const prefixId = `${conn.bridgeId}__`;
          const prefixConnId = `${conn.connectionId}__`;

          if (prefixWsId && rawName.startsWith(prefixWsId)) {
            targetBridge = conn;
            clonedParams.name = rawName.slice(prefixWsId.length);
            break;
          }
          if (rawName.startsWith(prefixId)) {
            targetBridge = conn;
            clonedParams.name = rawName.slice(prefixId.length);
            break;
          }
          if (rawName.startsWith(prefixConnId)) {
            targetBridge = conn;
            clonedParams.name = rawName.slice(prefixConnId.length);
            break;
          }
        }

        // If no prefix match, search active bridges for tool ownership
        if (!targetBridge) {
          for (const conn of this.connections.values()) {
            if (conn.tools.some((t) => t.name === rawName)) {
              targetBridge = conn;
              break;
            }
          }
        }
      } else if (request.method === 'resources/read' && typeof clonedParams.uri === 'string') {
        const uri = clonedParams.uri;
        for (const conn of this.connections.values()) {
          if ((conn.resources || []).some((r) => r.uri === uri)) {
            targetBridge = conn;
            break;
          }
        }
      } else if (request.method === 'prompts/get' && typeof clonedParams.name === 'string') {
        const promptName = clonedParams.name;
        for (const conn of this.connections.values()) {
          if ((conn.prompts || []).some((p) => p.name === promptName)) {
            targetBridge = conn;
            break;
          }
        }
      }
    }

    // 3. Fallback to first active bridge
    if (!targetBridge) {
      targetBridge = this.getBridge();
    }

    if (!targetBridge) {
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32001,
          message: targetWorkspaceId
            ? `No active bridge connection found for workspace '${targetWorkspaceId}'`
            : targetBridgeId
              ? `No active bridge connection found with bridgeId '${targetBridgeId}'`
              : 'No connected Local MCP Bridge available on Gateway',
        },
      };
    }

    const requestId = request.id ?? `req-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const forwardedPayload = clonedParams
      ? { ...request, params: clonedParams, id: requestId }
      : { ...request, id: requestId };

    const forwardedMsg: GatewayWsMessage = {
      type: 'request',
      requestId,
      bridgeId: targetBridge.bridgeId,
      payload: forwardedPayload,
    };

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timeoutTimer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        resolve({
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: -32000,
            message: `Gateway request to bridge '${targetBridge.bridgeId}' timed out after ${timeoutMs}ms`,
          },
        });
      }, timeoutMs);

      this.pendingRequests.set(requestId, {
        resolve: (resp: JsonRpcResponse) => {
          resolve({ ...resp, id: request.id });
        },
        reject,
        timeoutTimer,
      });

      try {
        targetBridge.ws.send(JSON.stringify(forwardedMsg));
      } catch (err: any) {
        clearTimeout(timeoutTimer);
        this.pendingRequests.delete(requestId);
        resolve({
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: -32002,
            message: `Failed to send WebSocket message to bridge '${targetBridge.bridgeId}': ${err?.message || err}`,
          },
        });
      }
    });
  }

  /**
   * Handle incoming WebSocket response from a Local MCP Bridge
   */
  public handleBridgeResponse(msg: GatewayWsMessage): void {
    if (!msg.requestId) return;

    const pending = this.pendingRequests.get(msg.requestId);
    if (pending) {
      clearTimeout(pending.timeoutTimer);
      this.pendingRequests.delete(msg.requestId);

      const jsonRpcResp: JsonRpcResponse = msg.payload || {
        jsonrpc: '2.0',
        id: msg.requestId,
        result: msg.payload,
      };
      pending.resolve(jsonRpcResp);
    }
  }
}

