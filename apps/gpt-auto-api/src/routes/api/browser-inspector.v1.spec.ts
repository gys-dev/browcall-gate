import express from 'express';
import { CommuteEvent } from 'interfaces';
import apiRoutes from '../index';

const mockSendControlRequest = jest.fn();

jest.mock('../../services/websocket', () => ({
  getWebsocketServerInstance: () => ({
    getListeningPort: () => 8765,
    getConnectionsSummary: () => [],
    getConnectedTabs: () => [
      {
        connectionId: 'conn-tab-12',
        tabId: 12,
        host: 'chatgpt.com',
        url: 'https://chatgpt.com/',
        title: 'ChatGPT',
        connectedAt: '2026-01-01T00:00:00.000Z',
        inFlightCount: 0,
        queuedCount: 0,
      },
    ],
    sendControlRequest: (...args: any[]) => mockSendControlRequest(...args),
  }),
}));

function invokeRoute(
  app: express.Express,
  method: string,
  url: string,
  body: Record<string, any> = {}
) {
  return new Promise<{ statusCode: number; body: any }>((resolve, reject) => {
    const req: any = {
      method: method.toUpperCase(),
      url,
      originalUrl: url,
      path: url,
      headers: {},
      query: {},
      body,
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

describe('Browser Inspector & MCP Routes', () => {
  const app = express();
  app.use(apiRoutes);

  beforeEach(() => {
    mockSendControlRequest.mockReset();
  });

  it('lists connected browser tabs on GET /v1/browser/tabs', async () => {
    const { statusCode, body } = await invokeRoute(app, 'GET', '/v1/browser/tabs');
    expect(statusCode).toBe(200);
    expect(body.count).toBe(1);
    expect(body.tabs[0]).toMatchObject({
      tabId: 12,
      host: 'chatgpt.com',
    });
  });

  it('forwards DOM inspect requests on POST /v1/browser/inspect', async () => {
    mockSendControlRequest.mockResolvedValue({
      ok: true,
      tabId: 12,
      host: 'chatgpt.com',
      htmlExcerpt: '<main><button>Send</button></main>',
      health: [{ key: 'composingBtn', matchCount: 1 }],
    });

    const { statusCode, body } = await invokeRoute(app, 'POST', '/v1/browser/inspect', {
      tabId: 12,
      selector: 'main',
    });

    expect(statusCode).toBe(200);
    expect(body.ok).toBe(true);
    expect(mockSendControlRequest).toHaveBeenCalledWith(
      { tabId: 12, connectionId: undefined, host: undefined },
      CommuteEvent.DomInspect,
      CommuteEvent.DomInspectResponse,
      expect.objectContaining({ selector: 'main' })
    );
  });

  it('forwards selector updates on POST /v1/browser/selectors', async () => {
    mockSendControlRequest.mockResolvedValue({
      ok: true,
      tabId: 12,
      host: 'chatgpt.com',
      selectors: { composingBtn: '[data-testid="send-button"]' },
    });

    const { statusCode, body } = await invokeRoute(app, 'POST', '/v1/browser/selectors', {
      tabId: 12,
      fieldKey: 'composingBtn',
      value: '[data-testid="send-button"]',
    });

    expect(statusCode).toBe(200);
    expect(body.ok).toBe(true);
    expect(mockSendControlRequest).toHaveBeenCalledWith(
      { tabId: 12, connectionId: undefined, host: undefined },
      CommuteEvent.SelectorUpdate,
      CommuteEvent.SelectorUpdateResponse,
      expect.objectContaining({
        action: 'update',
        fieldKey: 'composingBtn',
        value: '[data-testid="send-button"]',
      })
    );
  });

  it('lists and executes browser inspector tools via stateless POST /mcp', async () => {
    const listRes = await invokeRoute(app, 'POST', '/mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    expect(listRes.statusCode).toBe(200);
    const toolNames = listRes.body.result.tools.map((t: any) => t.name);
    expect(toolNames).toEqual([
      'browcall_list_tabs',
      'browcall_read_tab_html',
      'browcall_test_tab_selectors',
      'browcall_update_tab_selectors',
    ]);

    const callRes = await invokeRoute(app, 'POST', '/mcp', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'browcall_list_tabs', arguments: {} },
    });
    expect(callRes.statusCode).toBe(200);
    const parsed = JSON.parse(callRes.body.result.content[0].text);
    expect(parsed.count).toBe(1);
    expect(parsed.tabs[0].tabId).toBe(12);
  });
});
