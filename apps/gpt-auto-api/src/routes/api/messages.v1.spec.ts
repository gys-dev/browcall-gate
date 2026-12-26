import express from 'express';
import { messagesRouter } from './messages.v1';

const sendRequestMock = jest.fn();

jest.mock('../../services/websocket', () => ({
  getWebsocketServerInstance: () => ({
    sendRequest: sendRequestMock,
    cancelRequest: jest.fn(),
  }),
}));

jest.mock('../../utils/claude-message-csv', () => ({
  logClaudeMessage: jest.fn().mockResolvedValue(undefined),
  logClaudeRequest: jest.fn().mockResolvedValue(undefined),
}));

function postMessages(
  app: express.Express,
  url: string,
  body: Record<string, unknown>
) {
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

describe('POST /v1/messages workspace-to-tab mapping', () => {
  beforeEach(() => {
    sendRequestMock.mockReset();
    sendRequestMock.mockImplementation((_payload, callback) => {
      callback('stop', 'Done', _payload.data.uuid);
    });
  });

  it('auto-detects workspaceId from Claude Code working directory and strips <system-reminder> blocks', async () => {
    const app = express();
    app.use('/v1/messages', messagesRouter);

    const { statusCode, body } = await postMessages(app, '/v1/messages', {
      model: 'claude-3-5-sonnet',
      stream: false,
      system: [
        "You are Claude Code, Anthropic's official CLI for Claude.",
        '# Environment',
        ' - Primary working directory: /Users/dev/mighty-note-backend',
      ].join('\n'),
      messages: [
        {
          role: 'user',
          content: '<system-reminder>\n# claudeMd\n...\n</system-reminder>\nhello world',
        },
      ],
    });

    expect(statusCode).toBe(200);
    expect(body.content[0].text).toBe('Done');
    expect(sendRequestMock).toHaveBeenCalledTimes(1);
    expect(sendRequestMock.mock.calls[0][0].data.text).toBe('hello world');
    expect(sendRequestMock.mock.calls[0][2]).toEqual({
      workspaceId: 'mighty_note_backend',
      autoBindUnbound: true,
    });
  });

  it('prefers explicit /w/:workspaceId path prefix over cwd detection', async () => {
    const app = express();
    app.use('/w/:workspaceId/v1/messages', messagesRouter);

    await postMessages(app, '/w/explicit_ws/v1/messages', {
      model: 'claude-3-5-sonnet',
      stream: false,
      system: '# Environment\n - Primary working directory: /Users/dev/mighty-note-backend',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(sendRequestMock).toHaveBeenCalledTimes(1);
    expect(sendRequestMock.mock.calls[0][2]).toEqual({
      workspaceId: 'explicit_ws',
      autoBindUnbound: true,
    });
  });

  it('does not leak init-only <system-reminder> blocks into initialContext.initialUser or forwarded text', async () => {
    const app = express();
    app.use('/v1/messages', messagesRouter);

    await postMessages(app, '/v1/messages', {
      model: 'claude-3-5-sonnet',
      stream: false,
      system: "You are Claude Code, Anthropic's official CLI for Claude.\n - Primary working directory: /Users/dev/mighty-note-backend",
      messages: [
        {
          role: 'user',
          content: '<system-reminder>\n# claudeMd\nCLAUDE.md contents...\n</system-reminder>',
        },
        {
          role: 'user',
          content: 'Check health endpoint',
        },
      ],
    });

    expect(sendRequestMock).toHaveBeenCalledTimes(1);
    const forwarded = sendRequestMock.mock.calls[0][0];
    expect(forwarded.data.text).toBe('Check health endpoint');
    expect(forwarded.data.initialContext.initialUser).toBe('');
    expect(forwarded.data.initialContext.initialUser).not.toContain('<system-reminder>');
    expect(sendRequestMock.mock.calls[0][2]).toEqual({
      workspaceId: 'mighty_note_backend',
      autoBindUnbound: true,
    });
  });
});
