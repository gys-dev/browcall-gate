import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { CommuteEvent } from 'interfaces';
import { getWebsocketServerInstance, TabTargetFilter } from '../../services/websocket';
import { setupSSEResponse, writeSSEData, endSSEResponse, startSSEKeepAlive } from '../../utils/sse';
import { validateChatCompletions } from '../../middlewares/validation';
import { computeSafeStreamDelta } from '../../utils/stream-delta';
import { sseRouter } from './sse.v1';
import {
  stripAgentInitSystemPrompt,
  stripClaudeAgentInitContext,
} from '../../services/context-compactor';
import { resolveWorkspaceTarget } from '../../services/workspace-resolver';

const chatRouter = Router({ mergeParams: true });

// Mount /v1/chat/sse under chatRouter
chatRouter.use('/sse', sseRouter);

interface MessageContentText {
  type: 'text';
  text: string;
}
interface MessageContentImage {
  type: 'image_url';
  image_url: { url: string };
}
type MessageContent = MessageContentText | MessageContentImage;
interface Message {
  content: MessageContent[] | string;
  role?: string;
}

chatRouter.post('/completions', validateChatCompletions, async (req: Request, res: Response) => {
  const { messages, outputFormat: rawOutputFormat, stream, model: clientModel } = req.body as {
    messages: Message[];
    outputFormat?: string;
    stream?: boolean;
    model?: string;
  };

  const outputFormat = rawOutputFormat || 'markdown';
  const model = clientModel || 'gpt-auto';

  if (stream) {
    setupSSEResponse(res);
  }

  const extractMessageText = (msg: Message): string => {
    if (Array.isArray(msg.content)) {
      const text =
        (msg.content.find((i) => i.type === 'text') as MessageContentText | undefined)?.text ?? '';
      const image =
        (msg.content.find((i) => i.type === 'image_url') as MessageContentImage | undefined)
          ?.image_url?.url ?? '';
      return image ? `${text}\n[Image: ${image}]` : text;
    }
    return typeof msg.content === 'string' ? msg.content : '';
  };

  const systemMessages = messages.filter((m) => m.role === 'system' || m.role === 'developer');
  const nonSystemMessages = messages.filter((m) => m.role !== 'system' && m.role !== 'developer');
  const rawSystemTexts = systemMessages.map(extractMessageText);
  const rawNonSystemTexts = nonSystemMessages.map(extractMessageText);

  const workspaceResolution = await resolveWorkspaceTarget({
    req,
    texts: [...rawSystemTexts, ...rawNonSystemTexts],
  });
  const targetFilter: TabTargetFilter | undefined = workspaceResolution.workspaceId
    ? {
        workspaceId: workspaceResolution.workspaceId,
        ...(workspaceResolution.projectDir ? { projectDir: workspaceResolution.projectDir } : {}),
        autoBindUnbound: true,
      }
    : undefined;
  if (workspaceResolution.workspaceId) {
    console.log(
      `[Chat API] Resolved workspace='${workspaceResolution.workspaceId}' source=${workspaceResolution.source}${
        workspaceResolution.detectedCwd ? ` cwd=${workspaceResolution.detectedCwd}` : ''
      }${workspaceResolution.projectDir ? ` confirmed=${workspaceResolution.projectDir}` : ''}`
    );
  }

  const wsServer = getWebsocketServerInstance();
  const alreadyInitialized = wsServer.isConnectionInitialized(
    workspaceResolution.workspaceId ? { workspaceId: workspaceResolution.workspaceId } : undefined
  );

  const systemText = rawSystemTexts
    .map((text) => stripAgentInitSystemPrompt(text))
    .filter(Boolean)
    .join('\n\n');

  let requestPayload: string;
  if (alreadyInitialized && nonSystemMessages.length > 1) {
    let lastAssistantIdx = -1;
    for (let i = nonSystemMessages.length - 1; i >= 0; i--) {
      if (nonSystemMessages[i].role === 'assistant') {
        lastAssistantIdx = i;
        break;
      }
    }
    const deltaMessages =
      lastAssistantIdx >= 0 && lastAssistantIdx < nonSystemMessages.length - 1
        ? nonSystemMessages.slice(lastAssistantIdx + 1)
        : [nonSystemMessages[nonSystemMessages.length - 1]];
    requestPayload = deltaMessages
      .map((msg) => stripClaudeAgentInitContext(extractMessageText(msg)))
      .filter(Boolean)
      .join('\n\n');
  } else {
    requestPayload = rawNonSystemTexts
      .map((text) => stripClaudeAgentInitContext(text))
      .filter(Boolean)
      .join('\n\n');
  }

  const MAX_PAYLOAD_LEN = 50_000;
  if (requestPayload.length > MAX_PAYLOAD_LEN) {
    requestPayload = requestPayload.slice(-MAX_PAYLOAD_LEN);
  }

  const initialUserText = nonSystemMessages[0]
    ? stripClaudeAgentInitContext(extractMessageText(nonSystemMessages[0]))
    : '';

  const uuid = randomUUID();
  const socketPayload = {
    type: CommuteEvent.Chat,
    data: {
      uuid,
      text: requestPayload,
      ...(systemText || initialUserText
        ? {
            initialContext: {
              system: systemText,
              initialUser: initialUserText,
            },
          }
        : {}),
      outputFormat,
    },
  };

  let responseFinished = false;
  let emittedText = '';
  const stopKeepAlive = stream ? startSSEKeepAlive(res) : null;

  const handleClientDisconnect = () => {
    if (!responseFinished) {
      responseFinished = true;
      stopKeepAlive?.();
      wsServer.cancelRequest(uuid);
    }
  };
  res.on('close', handleClientDisconnect);

  wsServer.sendRequest(socketPayload, (type, response, sourceUuid) => {
    if (responseFinished) return;

    try {
      const fullText = (response || '').trim();
      const { delta: deltaText, emitted } = computeSafeStreamDelta(emittedText, fullText);
      if (deltaText) {
        emittedText = emitted;
      }

      let renderedContent: unknown;
      if (outputFormat === 'json') {
        try {
          renderedContent = JSON.parse(fullText);
        } catch {
          renderedContent = { text: fullText };
        }
      } else {
        renderedContent = { text: fullText };
      }

      if (type === 'stop' && sourceUuid === uuid) {
        responseFinished = true;
        stopKeepAlive?.();
        res.off('close', handleClientDisconnect);

        if (stream) {
          if (deltaText) {
            writeSSEData(
              res,
              {
                id: `chatcmpl-${uuid}`,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model,
                choices: [
                  {
                    index: 0,
                    delta: { content: deltaText },
                    finish_reason: null,
                  },
                ],
              },
              ''
            );
          }
          // Send final finish_reason block
          writeSSEData(
            res,
            {
              id: `chatcmpl-${uuid}`,
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model,
              choices: [
                {
                  index: 0,
                  delta: {},
                  finish_reason: 'stop',
                },
              ],
            },
            ''
          );
          endSSEResponse(res, '');
        } else {
          res.json({
            id: `chatcmpl-${uuid}`,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: fullText,
                },
                finish_reason: 'stop',
              },
            ],
            data: renderedContent,
          });
        }
      } else if (stream && deltaText) {
        writeSSEData(
          res,
          {
            id: `chatcmpl-${uuid}`,
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                delta: { content: deltaText },
                finish_reason: null,
              },
            ],
          },
          ''
        );
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error('[Chat API] Error in WS callback:', errorMessage);
      if (!responseFinished) {
        responseFinished = true;
        stopKeepAlive?.();
        res.off('close', handleClientDisconnect);
        if (stream) {
          endSSEResponse(res, '');
        } else {
          res.status(500).json({ error: errorMessage || 'Internal server error' });
        }
      }
    }
  }, targetFilter);
});

export { chatRouter };