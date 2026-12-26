import { Router } from 'express';
import { chatRouter } from './api/chat.v1';
import { sseRouter } from './api/sse.v1';
import { messagesRouter } from './api/messages.v1';
import { healthRouter } from './api/health.v1';
import { browserInspectorRouter } from './api/browser-inspector.v1';
import { createBrowserMcpRouter } from './api/mcp.v1';

const router = Router();

// Health & connection inspection endpoints
router.use(healthRouter);

// Browser DOM & selector inspection endpoints + MCP server
router.use('/v1/browser', browserInspectorRouter);
router.use(createBrowserMcpRouter());

// Live rendering SSE endpoints
router.use('/sse', sseRouter);
router.use('/v1/sse', sseRouter);

// Anthropic Messages API (Claude Code)
router.use('/v1/messages', messagesRouter);
router.use('/w/:workspaceId/v1/messages', messagesRouter);

// OpenAI Chat Completions API & /v1/chat/sse
router.use('/v1/chat', chatRouter);
router.use('/w/:workspaceId/v1/chat', chatRouter);

export default router;