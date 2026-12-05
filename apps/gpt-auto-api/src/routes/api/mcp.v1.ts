import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  PingRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  BROWSER_INSPECTOR_TOOLS,
  executeBrowserInspectorTool,
} from '../../services/browser-tools';

function createBrowserMcpServer(): Server {
  const server = new Server(
    {
      name: 'browcall-browser-inspector',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: BROWSER_INSPECTOR_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    return executeBrowserInspectorTool(name, (args || {}) as Record<string, unknown>);
  });

  server.setRequestHandler(PingRequestSchema, async () => ({}));
  return server;
}

export function createBrowserMcpRouter(): Router {
  const router = Router();
  const streamableTransports = new Map<string, StreamableHTTPServerTransport>();
  const sseTransports = new Map<string, SSEServerTransport>();

  router.post('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    let transport = sessionId ? streamableTransports.get(sessionId) : undefined;

    if (!transport) {
      const rpc = req.body;

      // Support stateless direct JSON-RPC calls (without prior initialize)
      if (rpc?.jsonrpc === '2.0' && rpc.method && rpc.method !== 'initialize') {
        if (rpc.method === 'tools/list') {
          res.json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { tools: BROWSER_INSPECTOR_TOOLS },
          });
          return;
        }
        if (rpc.method === 'tools/call') {
          try {
            const result = await executeBrowserInspectorTool(
              rpc.params?.name,
              rpc.params?.arguments || {}
            );
            res.json({ jsonrpc: '2.0', id: rpc.id, result });
          } catch (err: any) {
            res.status(500).json({
              jsonrpc: '2.0',
              id: rpc.id,
              error: { code: -32603, message: err?.message || 'Tool execution failed' },
            });
          }
          return;
        }
      }

      if (!rpc || rpc.jsonrpc !== '2.0' || rpc.method !== 'initialize') {
        res.status(400).json({
          jsonrpc: '2.0',
          id: rpc?.id || null,
          error: { code: -32600, message: 'Invalid Request' },
        });
        return;
      }

      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (newSessionId) => {
          streamableTransports.set(newSessionId, transport!);
        },
      });

      transport.onclose = () => {
        if (transport?.sessionId) {
          streamableTransports.delete(transport.sessionId);
        }
      };

      const mcpServer = createBrowserMcpServer();
      await mcpServer.connect(transport);
    }

    await transport.handleRequest(req, res, req.body);
  });

  router.get('/mcp', async (req: Request, res: Response) => {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    const transport = sessionId ? streamableTransports.get(sessionId) : undefined;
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
    const transport = sessionId ? streamableTransports.get(sessionId) : undefined;
    if (!transport) {
      res.status(404).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Session not found' },
      });
      return;
    }
    await transport.handleRequest(req, res);
    streamableTransports.delete(sessionId!);
  });

  router.get('/mcp/sse', async (req: Request, res: Response) => {
    res.setHeader('X-Accel-Buffering', 'no');
    const messagesEndpoint = `${req.baseUrl || ''}/mcp/messages`;
    const transport = new SSEServerTransport(messagesEndpoint, res);
    sseTransports.set(transport.sessionId, transport);

    transport.onclose = () => {
      sseTransports.delete(transport.sessionId);
    };

    const mcpServer = createBrowserMcpServer();
    await mcpServer.connect(transport);
  });

  router.post('/mcp/messages', async (req: Request, res: Response) => {
    const sessionId = req.query.sessionId as string;
    const transport = sessionId ? sseTransports.get(sessionId) : undefined;
    if (!transport) {
      res.status(400).send('MCP SSE session not found');
      return;
    }
    await transport.handlePostMessage(req, res, req.body);
  });

  return router;
}
