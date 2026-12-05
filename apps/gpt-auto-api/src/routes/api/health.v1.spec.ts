import express from 'express';
import apiRoutes from '../index';

jest.mock('../../services/websocket', () => ({
  getWebsocketServerInstance: () => ({
    getListeningPort: () => 8765,
    getConnectionsSummary: () => [
      {
        id: 'conn-1',
        readyState: 1,
        contextInitialized: true,
        inFlightCount: 0,
        queuedCount: 0,
      },
    ],
  }),
}));

function invokeRoute(app: express.Express, method: string, url: string) {
  return new Promise<{ statusCode: number; body: any }>((resolve, reject) => {
    const req: any = {
      method: method.toUpperCase(),
      url,
      originalUrl: url,
      path: url,
      headers: {},
      query: {},
      body: {},
    };
    let statusCode = 200;
    const res: any = {
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(payload: any) {
        resolve({ statusCode, body: payload });
        return res;
      },
      send(payload: any) {
        resolve({ statusCode, body: payload });
        return res;
      },
      setHeader() {
        return res;
      },
    };
    app(req, res, (err?: any) => {
      if (err) reject(err);
      else reject(new Error(`Route ${method} ${url} not handled`));
    });
  });
}

describe('GPT Auto API Health & Connections Routes', () => {
  const app = express();
  app.use(apiRoutes);

  it('returns service health and active connection summary on GET /health', async () => {
    const { statusCode, body } = await invokeRoute(app, 'GET', '/health');
    expect(statusCode).toBe(200);
    expect(body).toMatchObject({
      status: 'ok',
      service: 'gpt-auto-api',
      wsPort: 8765,
      activeConnectionsCount: 1,
    });
    expect(Array.isArray(body.connections)).toBe(true);
    expect(body.connections[0].id).toBe('conn-1');
  });

  it('returns active connections on GET /connections', async () => {
    const { statusCode, body } = await invokeRoute(app, 'GET', '/connections');
    expect(statusCode).toBe(200);
    expect(body.count).toBe(1);
    expect(body.connections[0]).toMatchObject({
      id: 'conn-1',
      readyState: 1,
      contextInitialized: true,
      inFlightCount: 0,
      queuedCount: 0,
    });
  });
});
