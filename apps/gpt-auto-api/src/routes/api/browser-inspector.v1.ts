import { Router, Request, Response } from 'express';
import { getWebsocketServerInstance } from '../../services/websocket';
import { inspectTabDom, updateTabSelectors } from '../../services/browser-tools';

export const browserInspectorRouter = Router();

browserInspectorRouter.get('/tabs', (_req: Request, res: Response) => {
  const wsServer = getWebsocketServerInstance();
  const tabs = wsServer.getConnectedTabs();
  res.json({
    count: tabs.length,
    tabs,
  });
});

browserInspectorRouter.post('/inspect', async (req: Request, res: Response) => {
  try {
    const result = await inspectTabDom(req.body || {});
    res.json(result);
  } catch (err: any) {
    res.status(400).json({
      ok: false,
      error: err?.message || 'Failed to inspect browser tab',
    });
  }
});

browserInspectorRouter.post('/selectors', async (req: Request, res: Response) => {
  try {
    const result = await updateTabSelectors(req.body || {});
    res.json(result);
  } catch (err: any) {
    res.status(400).json({
      ok: false,
      error: err?.message || 'Failed to update browser tab selectors',
    });
  }
});

browserInspectorRouter.post('/bind', async (req: Request, res: Response) => {
  try {
    const { workspaceId, tabId, connectionId, host } = (req.body || {}) as {
      workspaceId?: string;
      tabId?: number;
      connectionId?: string;
      host?: string;
    };
    if (typeof workspaceId !== 'string') {
      res.status(400).json({ ok: false, error: 'workspaceId string is required' });
      return;
    }
    const wsServer = getWebsocketServerInstance();
    const result = await wsServer.bindWorkspace(
      {
        tabId: typeof tabId === 'number' ? tabId : undefined,
        connectionId: typeof connectionId === 'string' ? connectionId : undefined,
        host: typeof host === 'string' ? host : undefined,
      },
      workspaceId
    );
    res.json(result);
  } catch (err: any) {
    res.status(400).json({
      ok: false,
      error: err?.message || 'Failed to bind workspace to browser tab',
    });
  }
});

browserInspectorRouter.post('/health-check', async (req: Request, res: Response) => {
  try {
    const { workspaceId, tabId, connectionId, host } = (req.body || {}) as {
      workspaceId?: string;
      tabId?: number;
      connectionId?: string;
      host?: string;
    };
    const wsServer = getWebsocketServerInstance();
    const result = await wsServer.checkSelectorHealth({
      workspaceId: typeof workspaceId === 'string' ? workspaceId : undefined,
      tabId: typeof tabId === 'number' ? tabId : undefined,
      connectionId: typeof connectionId === 'string' ? connectionId : undefined,
      host: typeof host === 'string' ? host : undefined,
    });
    res.json(result);
  } catch (err: any) {
    res.status(400).json({
      ok: false,
      error: err?.message || 'Failed to run selector health check',
    });
  }
});
