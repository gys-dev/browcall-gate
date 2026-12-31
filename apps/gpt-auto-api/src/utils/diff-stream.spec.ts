import http from 'http';
import { DiffEvent } from 'interfaces';
import {
  createRequestDiffCollector,
  formatDiffEventMarkdown,
  formatDiffMarkdown,
} from './diff-stream';

function makeDiffEvent(overrides: Partial<DiffEvent> = {}): DiffEvent {
  return {
    eventId: 'diff_1',
    connectionId: 'conn-1',
    bridgeId: 'bridge-a',
    workspaceId: 'ws_a',
    projectDir: '/repo/ws_a',
    relativePath: 'src/index.ts',
    toolName: 'edit_file',
    patch: '@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n',
    stats: { added: 1, removed: 1 },
    truncated: false,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

describe('formatDiffMarkdown', () => {
  it('returns empty string when there are no events', () => {
    expect(formatDiffMarkdown([])).toBe('');
  });

  it('formats workspace-scoped markdown diff blocks with stats and truncation note', () => {
    const md = formatDiffMarkdown([
      makeDiffEvent({ truncated: true, workspaceId: 'alpha', relativePath: 'src/app.ts' }),
    ]);

    expect(md).toContain('**File Changes**');
    expect(md).toContain('`[alpha] src/app.ts` (+1 / -1)');
    expect(md).toContain('```diff');
    expect(md).toContain('-const a = 1;');
    expect(md).toContain('+const a = 2;');
    expect(md).toContain('_...diff truncated_');
  });
});

describe('createRequestDiffCollector', () => {
  it('collects matching diff SSE events and releases resources on drainAndDispose', async () => {
    let activeSubscribers = 0;
    let closeDetected!: () => void;
    const closedPromise = new Promise<void>((resolve) => {
      closeDetected = resolve;
    });

    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/diffs/stream')) {
        activeSubscribers++;
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        const matching = makeDiffEvent({ eventId: 'evt-1', workspaceId: 'ws_a' });
        const other = makeDiffEvent({ eventId: 'evt-2', workspaceId: 'ws_b' });
        res.write(': keepalive\n\n');
        res.write(`id: ${matching.eventId}\nevent: diff\ndata: ${JSON.stringify(matching)}\n\n`);
        res.write(`id: ${other.eventId}\nevent: diff\ndata: ${JSON.stringify(other)}\n\n`);

        req.on('close', () => {
          activeSubscribers--;
          closeDetected();
        });
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');

    const collector = createRequestDiffCollector({
      gatewayUrl: `http://127.0.0.1:${addr.port}`,
      workspaceId: 'ws_a',
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const events = collector.drainAndDispose();
    expect(events).toHaveLength(1);
    expect(events[0].eventId).toBe('evt-1');

    // Second drain must be empty because RAM was released immediately
    expect(collector.drainAndDispose()).toEqual([]);

    await closedPromise;
    expect(activeSubscribers).toBe(0);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('formats single realtime event with optional header', () => {
    const first = formatDiffEventMarkdown(makeDiffEvent({ relativePath: 'a.ts' }), true);
    const second = formatDiffEventMarkdown(makeDiffEvent({ relativePath: 'b.ts' }), false);

    expect(first.startsWith('**File Changes**\n\n- `')).toBe(true);
    expect(second.startsWith('\n\n- `')).toBe(true);
    expect(second).not.toContain('**File Changes**');
  });

  it('streams matching diff events in real time via onEvent without retaining RAM', async () => {
    const streamed: DiffEvent[] = [];
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/diffs/stream')) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const evt = makeDiffEvent({ eventId: 'evt-live', workspaceId: 'ws_a' });
        res.write(`id: ${evt.eventId}\nevent: diff\ndata: ${JSON.stringify(evt)}\n\n`);
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');

    const collector = createRequestDiffCollector({
      gatewayUrl: `http://127.0.0.1:${addr.port}`,
      workspaceId: 'ws_a',
      onEvent: (event) => streamed.push(event),
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(streamed).toHaveLength(1);
    expect(streamed[0].eventId).toBe('evt-live');
    // Events were streamed directly and not retained in collector memory
    expect(collector.drainAndDispose()).toEqual([]);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('silently ignores unreachable gateway', async () => {
    const collector = createRequestDiffCollector({
      gatewayUrl: 'http://127.0.0.1:1',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(collector.drainAndDispose()).toEqual([]);
  });
});
