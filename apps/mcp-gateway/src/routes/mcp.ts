import { Router, Request, Response } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { randomUUID } from 'crypto';
import { BridgeManager, ToolsChangedEvent } from '../services/bridge-manager';
import { DiffHub } from '../services/diff-hub';
import {
  BUILTIN_BROWSER_TOOLS,
  executeBuiltinBrowserTool,
  isBuiltinBrowserTool,
} from '../services/browser-tools';
import { createSdkMcpServer } from '../services/mcp-server';
import { JsonRpcRequest } from '../types';

interface ActiveMcpSession {
  sessionId: string;
  transportType: 'sse' | 'streamable';
  transport: SSEServerTransport | StreamableHTTPServerTransport;
  server: Server;
  workspaceId?: string;
  debounceTimer?: NodeJS.Timeout;
}

const TOOL_LIST_CHANGED_DEBOUNCE_MS = 150;

export function createMcpRouter(bridgeManager: BridgeManager, diffHub: DiffHub = new DiffHub()): Router {
  const router = Router();
  const startedAt = new Date();
  const startedAtMs = Date.now();
  let toolsListChangedCount = 0;

  // Track active MCP SDK sessions (SSE & Streamable HTTP) so we can broadcast
  // `notifications/tools/list_changed` whenever aggregated tools change.
  const activeSessions = new Map<string, ActiveMcpSession>();

  const scheduleSessionToolListChanged = (session: ActiveMcpSession) => {
    if (session.debounceTimer) {
      clearTimeout(session.debounceTimer);
    }
    session.debounceTimer = setTimeout(() => {
      session.debounceTimer = undefined;
      if (!activeSessions.has(session.sessionId)) return;
      session.server
        .sendToolListChanged()
        .then(() => {
          toolsListChangedCount += 1;
        })
        .catch(() => {
          // Ignore closed/half-open streams (e.g. Streamable HTTP client without GET /mcp listener)
        });
    }, TOOL_LIST_CHANGED_DEBOUNCE_MS);
  };

  const cleanupSession = (sessionId: string) => {
    const session = activeSessions.get(sessionId);
    if (!session) return;
    if (session.debounceTimer) {
      clearTimeout(session.debounceTimer);
    }
    activeSessions.delete(sessionId);
  };

  bridgeManager.subscribeToolsChanged((event: ToolsChangedEvent) => {
    for (const session of activeSessions.values()) {
      const matchesScope = session.workspaceId
        ? event.scope === 'workspace' && event.workspaceId === session.workspaceId
        : event.scope === 'global';
      if (matchesScope) {
        scheduleSessionToolListChanged(session);
      }
    }
  });

  /**
   * Health Check Endpoint
   */
  router.get('/health', (req: Request, res: Response) => {
    const bridges = bridgeManager.getAllBridges();
    res.json({
      status: 'ok',
      service: 'mcp-gateway',
      uptimeMs: Date.now() - startedAtMs,
      startedAt: startedAt.toISOString(),
      activeBridgesCount: bridges.length,
      activeSessionsCount: activeSessions.size,
      toolsListChangedCount,
      bridges: bridges.map((b) => ({
        connectionId: b.connectionId,
        bridgeId: b.bridgeId,
        workspaceId: b.workspaceId,
        projectDir: b.projectDir,
        clientName: b.clientName,
        connectedAt: b.connectedAt,
        toolsCount: b.tools.length,
        healthStatus: b.healthStatus || 'healthy',
        latencyMs: b.latencyMs,
        missedPongs: b.missedPongs || 0,
        lastPongAt: b.lastPongAt,
      })),
    });
  });

  /**
   * Get Active Bridges & Aggregated Tool List
   */
  router.get('/bridges', (req: Request, res: Response) => {
    const bridges = bridgeManager.getAllBridges();
    const aggregatedTools = bridgeManager.getAggregatedTools();

    res.json({
      count: bridges.length,
      bridges: bridges.map((b) => ({
        connectionId: b.connectionId,
        bridgeId: b.bridgeId,
        workspaceId: b.workspaceId,
        projectDir: b.projectDir,
        projectContext: b.projectContext,
        clientName: b.clientName,
        connectedAt: b.connectedAt,
        healthStatus: b.healthStatus || 'healthy',
        latencyMs: b.latencyMs,
        missedPongs: b.missedPongs || 0,
        lastPongAt: b.lastPongAt,
        tools: b.tools,
      })),
      aggregatedTools,
    });
  });

  /**
   * Ask connected bridges to re-run tools/list on their local stdio MCP servers.
   * Any resulting definition changes trigger `notifications/tools/list_changed`.
   */
  router.post('/bridges/refresh-tools', (req: Request, res: Response) => {
    const workspaceId =
      (req.query.workspaceId as string) ||
      (req.headers['x-workspace-id'] as string) ||
      (req.body?.workspaceId as string) ||
      undefined;
    const notifiedBridges = bridgeManager.requestToolsRefresh(workspaceId);
    res.json({
      ok: true,
      workspaceId,
      notifiedBridges,
    });
  });

  /**
   * Ephemeral File Diff History Endpoint (TTL/bounded ring buffer)
   */
  router.get('/diffs', (req: Request, res: Response) => {
    const workspaceId =
      (req.query.workspaceId as string) || (req.headers['x-workspace-id'] as string) || undefined;
    const connectionId = (req.query.connectionId as string) || undefined;
    const bridgeId =
      (req.query.bridgeId as string) || (req.headers['x-bridge-id'] as string) || undefined;
    const sinceParam = req.query.since as string | undefined;
    const drain = req.query.drain === 'true' || req.query.drain === '1';

    let sinceMs: number | undefined;
    if (sinceParam) {
      const numeric = Number(sinceParam);
      sinceMs = Number.isFinite(numeric) ? numeric : Date.parse(sinceParam);
      if (Number.isNaN(sinceMs)) {
        sinceMs = undefined;
      }
    }

    const events = diffHub.query({ workspaceId, connectionId, bridgeId }, { sinceMs, drain });
    res.json({
      count: events.length,
      events,
    });
  });

  /**
   * Clear buffered diff events immediately
   */
  router.delete('/diffs', (req: Request, res: Response) => {
    const workspaceId =
      (req.query.workspaceId as string) || (req.headers['x-workspace-id'] as string) || undefined;
    const connectionId = (req.query.connectionId as string) || undefined;
    const bridgeId =
      (req.query.bridgeId as string) || (req.headers['x-bridge-id'] as string) || undefined;
    const cleared = diffHub.clear({ workspaceId, connectionId, bridgeId });
    res.json({ cleared });
  });

  /**
   * Real-time File Diff SSE Stream (releases subscriber immediately on close)
   */
  router.get('/diffs/stream', (req: Request, res: Response) => {
    const workspaceId =
      (req.query.workspaceId as string) || (req.headers['x-workspace-id'] as string) || undefined;
    const connectionId = (req.query.connectionId as string) || undefined;
    const bridgeId =
      (req.query.bridgeId as string) || (req.headers['x-bridge-id'] as string) || undefined;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as Response & { flushHeaders?: () => void }).flushHeaders === 'function') {
      (res as Response & { flushHeaders: () => void }).flushHeaders();
    }

    const unsubscribe = diffHub.subscribe({ workspaceId, connectionId, bridgeId }, (event) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`id: ${event.eventId}\n`);
      res.write(`event: diff\n`);
      res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (typeof (res as Response & { flush?: () => void }).flush === 'function') {
        (res as Response & { flush: () => void }).flush();
      }
    });

    const keepAlive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(keepAlive);
        return;
      }
      res.write(': keepalive\n\n');
    }, 15_000);
    if (typeof keepAlive.unref === 'function') {
      keepAlive.unref();
    }

    const cleanup = () => {
      clearInterval(keepAlive);
      unsubscribe();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  /**
   * Official MCP Server-Sent Events (SSE) Endpoint
   * Using @modelcontextprotocol/sdk SSEServerTransport
   */
  router.get('/sse', async (req: Request, res: Response) => {
    console.log('[Gateway SSE] New SSE client connection initiated');
    res.setHeader('X-Accel-Buffering', 'no');

    const messagesEndpoint = `${req.baseUrl || ''}/messages`;
    const transport = new SSEServerTransport(messagesEndpoint, res);
    const workspaceId =
      (req.query.workspaceId as string) || (req.headers['x-workspace-id'] as string) || undefined;
    const sdkMcpServer = createSdkMcpServer(bridgeManager, workspaceId);

    activeSessions.set(transport.sessionId, {
      sessionId: transport.sessionId,
      transportType: 'sse',
      transport,
      server: sdkMcpServer,
      workspaceId,
    });

    transport.onclose = () => {
      console.log(`[Gateway SSE] SSE session closed: ${transport.sessionId}`);
      cleanupSession(transport.sessionId);
    };

    await sdkMcpServer.connect(transport);
  });

  /**
   * Messages Endpoint for SSE Transport
   */
  router.post('/messages', async (req: Request, res: Response) => {
    const sessionId = req.query.sessionId as string;
    const session = sessionId ? activeSessions.get(sessionId) : undefined;
    const transport = session?.transportType === 'sse'
      ? (session.transport as SSEServerTransport)
      : undefined;

    if (transport) {
      await transport.handlePostMessage(req, res, req.body);
      return;
    }

    // Fallback: handle direct JSON-RPC POST
    const jsonRpcReq = req.body as JsonRpcRequest;
    if (jsonRpcReq && jsonRpcReq.jsonrpc === '2.0' && jsonRpcReq.method) {
      try {
        if (jsonRpcReq.method === 'tools/call' && isBuiltinBrowserTool(jsonRpcReq.params?.name)) {
          const result = await executeBuiltinBrowserTool(
            jsonRpcReq.params?.name,
            jsonRpcReq.params?.arguments || {}
          );
          res.json({ jsonrpc: '2.0', id: jsonRpcReq.id, result });
          return;
        }
        const workspaceId =
          (req.query.workspaceId as string) || (req.headers['x-workspace-id'] as string);
        const response = await bridgeManager.forwardRequest(jsonRpcReq, undefined, 30000, workspaceId);
        res.json(response);
      } catch (err: any) {
        res.status(500).json({
          jsonrpc: '2.0',
          id: jsonRpcReq.id,
          error: { code: -32603, message: err?.message || err },
        });
      }
      return;
    }

    res.status(400).send('Session not found or invalid payload');
  });

  /**
   * Streamable HTTP MCP Endpoint (POST/GET/DELETE /mcp)
   */
  router.post('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    const existingSession = sessionId ? activeSessions.get(sessionId) : undefined;
    let transport =
      existingSession?.transportType === 'streamable'
        ? (existingSession.transport as StreamableHTTPServerTransport)
        : undefined;

    if (!transport) {
      const jsonRpcReq = req.body as JsonRpcRequest;
      const workspaceId =
        (req.query.workspaceId as string) || (req.headers['x-workspace-id'] as string);

      if (jsonRpcReq?.method !== 'initialize') {
        const bridgeId = (req.query.bridgeId as string) || (req.headers['x-bridge-id'] as string);

        if (jsonRpcReq?.jsonrpc === '2.0' && jsonRpcReq.method === 'tools/list' && !bridgeId) {
          res.json({
            jsonrpc: '2.0',
            id: jsonRpcReq.id,
            result: {
              tools: [...BUILTIN_BROWSER_TOOLS, ...bridgeManager.getAggregatedTools(workspaceId)],
            },
          });
          return;
        }

        if (
          jsonRpcReq?.jsonrpc === '2.0' &&
          jsonRpcReq.method === 'tools/call' &&
          isBuiltinBrowserTool(jsonRpcReq.params?.name)
        ) {
          try {
            const result = await executeBuiltinBrowserTool(
              jsonRpcReq.params?.name,
              jsonRpcReq.params?.arguments || {}
            );
            res.json({ jsonrpc: '2.0', id: jsonRpcReq.id, result });
          } catch (err: any) {
            res.status(500).json({
              jsonrpc: '2.0',
              id: jsonRpcReq.id,
              error: { code: -32603, message: `Browser Inspector Error: ${err?.message || err}` },
            });
          }
          return;
        }

        if (jsonRpcReq?.jsonrpc === '2.0' && jsonRpcReq.method) {
          try {
            const response = await bridgeManager.forwardRequest(
              jsonRpcReq,
              bridgeId,
              30000,
              workspaceId
            );
            res.json(response);
          } catch (err: any) {
            res.status(500).json({
              jsonrpc: '2.0',
              id: jsonRpcReq.id,
              error: { code: -32603, message: `Internal Gateway Error: ${err?.message || err}` },
            });
          }
          return;
        }
      }

      if (!jsonRpcReq || jsonRpcReq.jsonrpc !== '2.0' || jsonRpcReq.method !== 'initialize') {
        res.status(400).json({
          jsonrpc: '2.0',
          id: jsonRpcReq?.id || null,
          error: { code: -32600, message: 'Invalid Request' },
        });
        return;
      }

      const sdkMcpServer = createSdkMcpServer(bridgeManager, workspaceId);

      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (newSessionId) => {
          activeSessions.set(newSessionId, {
            sessionId: newSessionId,
            transportType: 'streamable',
            transport: transport!,
            server: sdkMcpServer,
            workspaceId: workspaceId || undefined,
          });
        },
      });

      transport.onclose = () => {
        if (transport?.sessionId) {
          cleanupSession(transport.sessionId);
        }
      };

      await sdkMcpServer.connect(transport);
    }

    await transport.handleRequest(req, res, req.body);
  });

  router.get('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    const session = sessionId ? activeSessions.get(sessionId) : undefined;
    const transport =
      session?.transportType === 'streamable'
        ? (session.transport as StreamableHTTPServerTransport)
        : undefined;

    if (!transport) {
      res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Missing or invalid MCP session ID' },
      });
      return;
    }

    await transport.handleRequest(req, res);
  });

  router.delete('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    const session = sessionId ? activeSessions.get(sessionId) : undefined;
    const transport =
      session?.transportType === 'streamable'
        ? (session.transport as StreamableHTTPServerTransport)
        : undefined;

    if (!transport) {
      res.status(404).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Session not found' },
      });
      return;
    }

    await transport.handleRequest(req, res);
    cleanupSession(sessionId!);
  });

  return router;
}
