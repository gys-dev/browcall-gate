import { Router, Request, Response } from 'express';
import { getWebsocketServerInstance } from '../../services/websocket';

const startedAt = new Date();
const startedAtMs = Date.now();

export const healthRouter = Router();

healthRouter.get('/health', (_req: Request, res: Response) => {
  const wsServer = getWebsocketServerInstance();
  const connections = wsServer.getConnectionsSummary();
  const httpPort = process.env.HTTP_PORT ? Number(process.env.HTTP_PORT) : 8766;
  const wsPort = wsServer.getListeningPort();

  res.json({
    status: 'ok',
    service: 'gpt-auto-api',
    httpPort,
    wsPort,
    uptimeMs: Date.now() - startedAtMs,
    startedAt: startedAt.toISOString(),
    activeConnectionsCount: connections.length,
    connections,
  });
});

healthRouter.get('/connections', (_req: Request, res: Response) => {
  const wsServer = getWebsocketServerInstance();
  const connections = wsServer.getConnectionsSummary();

  res.json({
    count: connections.length,
    connections,
  });
});
