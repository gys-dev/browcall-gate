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
