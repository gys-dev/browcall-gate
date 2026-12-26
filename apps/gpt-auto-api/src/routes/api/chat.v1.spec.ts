import express from 'express';
import { chatRouter } from './chat.v1';

const sendRequestMock = jest.fn();
const isConnectionInitializedMock = jest.fn();

jest.mock('../../services/websocket', () => ({
  getWebsocketServerInstance: () => ({
    sendRequest: sendRequestMock,
    cancelRequest: jest.fn(),
    isConnectionInitialized: isConnectionInitializedMock,
  }),
}));

function postChat(app: express.Express, url: string, body: Record<string, unknown>) {
  return new Promise<{ statusCode: number; body: any }>((resolve, reject) => {
    const req: any = {
      method: 'POST',
      url,
      originalUrl: url,
      path: url,
      params: {},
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
      setHeader: jest.fn(),
      write: jest.fn(),
      end: jest.fn(),
      on: jest.fn(),
      off: jest.fn(),
    };
    app(req, res, (err?: any) => {
      if (err) reject(err);
      else reject(new Error('Route not handled'));
    });
  });
}

describe('POST /v1/chat/completions workspace routing & initialContext', () => {
  beforeEach(() => {
    sendRequestMock.mockReset();
    isConnectionInitializedMock.mockReset();
    isConnectionInitializedMock.mockReturnValue(false);
    sendRequestMock.mockImplementation((_payload, callback) => {
      callback('stop', 'OK', _payload.data.uuid);
    });
  });

  it('resolves workspace before stripping init context and passes sanitized initialContext', async () => {
    const app = express();
    app.use('/v1/chat', chatRouter);

    const { statusCode, body } = await postChat(app, '/v1/chat/completions', {
      model: 'gpt-auto',
      stream: false,
      messages: [
        {
          role: 'system',
          content:
            "You are Claude Code, Anthropic's official CLI for Claude.\n - Primary working directory: /Users/dev/mighty-note-backend",
        },
        {
          role: 'user',
          content: '<system-reminder>\n# claudeMd\n...\n</system-reminder>\nList endpoints',
        },
      ],
    });

    expect(statusCode).toBe(200);
    expect(body.choices[0].message.content).toBe('OK');
    expect(sendRequestMock).toHaveBeenCalledTimes(1);

    const forwarded = sendRequestMock.mock.calls[0][0];
    expect(forwarded.data.text).toBe('List endpoints');
    expect(forwarded.data.text).not.toContain('<system-reminder>');
    expect(forwarded.data.initialContext).toEqual({
      system: '',
      initialUser: 'List endpoints',
    });
    expect(sendRequestMock.mock.calls[0][2]).toEqual({
      workspaceId: 'mighty_note_backend',
      autoBindUnbound: true,
    });
  });

  it('forwards only delta turn(s) when target workspace tab is already initialized', async () => {
    isConnectionInitializedMock.mockReturnValue(true);
    const app = express();
    app.use('/w/:workspaceId/v1/chat', chatRouter);

    await postChat(app, '/w/mighty_note_backend/v1/chat/completions', {
      model: 'gpt-auto',
      stream: false,
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'First question' },
        { role: 'assistant', content: 'First answer' },
        { role: 'user', content: '<system-reminder>noise</system-reminder>\nFollow-up question' },
      ],
    });

    expect(isConnectionInitializedMock).toHaveBeenCalledWith({
      workspaceId: 'mighty_note_backend',
    });
    const forwarded = sendRequestMock.mock.calls[0][0];
    expect(forwarded.data.text).toBe('Follow-up question');
    expect(forwarded.data.initialContext.system).toBe('Be concise.');
    expect(sendRequestMock.mock.calls[0][2]).toEqual({
      workspaceId: 'mighty_note_backend',
      autoBindUnbound: true,
    });
  });
});
