import http from 'http';
import https from 'https';
import { DiffEvent } from 'interfaces';

export interface DiffCollectorOptions {
  gatewayUrl?: string;
  workspaceId?: string;
  maxEvents?: number;
  maxTotalPatchChars?: number;
  onEvent?: (event: DiffEvent) => void;
}

export interface RequestDiffCollector {
  drainAndDispose: () => DiffEvent[];
  dispose: () => void;
}

const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:8767';
const DEFAULT_MAX_EVENTS = 20;
const DEFAULT_MAX_TOTAL_PATCH_CHARS = 128_000;
const MAX_LINE_BUFFER_CHARS = 256_000;

function isDiffEvent(value: unknown): value is DiffEvent {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<DiffEvent>;
  return (
    typeof candidate.eventId === 'string' &&
    typeof candidate.relativePath === 'string' &&
    typeof candidate.patch === 'string'
  );
}

export function formatDiffEventMarkdown(event: DiffEvent, includeHeader = false): string {
  const scope = event.workspaceId || event.bridgeId || 'local';
  const added = event.stats?.added ?? 0;
  const removed = event.stats?.removed ?? 0;
  const header = `- \`[${scope}] ${event.relativePath}\` (+${added} / -${removed})`;
  const body = event.patch.trimEnd();
  const truncationNote = event.truncated ? '\n_...diff truncated_' : '';
  const section = `${header}\n\`\`\`diff\n${body}\n\`\`\`${truncationNote}`;

  if (includeHeader) {
    return `**File Changes**\n\n${section}`;
  }
  return `\n\n${section}`;
}

export function formatDiffMarkdown(events: DiffEvent[]): string {
  if (!events || events.length === 0) return '';

  const sections = events.map((event, index) => formatDiffEventMarkdown(event, index === 0));
  return sections.join('');
}

export function createRequestDiffCollector(
  options: DiffCollectorOptions = {}
): RequestDiffCollector {
  const gatewayBase = (
    options.gatewayUrl ||
    process.env.MCP_GATEWAY_URL ||
    DEFAULT_GATEWAY_URL
  ).replace(/\/+$/, '');
  const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
  const maxTotalPatchChars = options.maxTotalPatchChars ?? DEFAULT_MAX_TOTAL_PATCH_CHARS;

  let events: DiffEvent[] = [];
  let eventCount = 0;
  let totalPatchChars = 0;
  let disposed = false;
  let req: http.ClientRequest | null = null;
  let res: http.IncomingMessage | null = null;
  let buffer = '';
  let currentEventName = '';
  let currentDataLines: string[] = [];

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    buffer = '';
    currentEventName = '';
    currentDataLines = [];

    if (res) {
      res.removeAllListeners();
      res.on('error', () => {});
      res.destroy();
      res = null;
    }
    if (req) {
      req.removeAllListeners();
      req.on('error', () => {});
      req.destroy();
      req = null;
    }
  };

  const flushEventBlock = () => {
    if (currentDataLines.length === 0) {
      currentEventName = '';
      return;
    }

    const eventName = currentEventName || 'message';
    const rawData = currentDataLines.join('\n');
    currentEventName = '';
    currentDataLines = [];

    if (eventName !== 'diff' || disposed) return;
    if (eventCount >= maxEvents || totalPatchChars >= maxTotalPatchChars) return;

    try {
      const parsed = JSON.parse(rawData);
      if (!isDiffEvent(parsed)) return;
      if (options.workspaceId && parsed.workspaceId !== options.workspaceId) return;

      const remainingChars = maxTotalPatchChars - totalPatchChars;
      if (remainingChars <= 0) return;

      const normalized: DiffEvent =
        parsed.patch.length > remainingChars
          ? {
              ...parsed,
              patch: parsed.patch.slice(0, remainingChars),
              truncated: true,
            }
          : parsed;

      eventCount++;
      totalPatchChars += normalized.patch.length;

      if (options.onEvent) {
        // Stream immediately without retaining DiffEvent objects in RAM
        options.onEvent(normalized);
      } else {
        events.push(normalized);
      }
    } catch {
      // Ignore malformed SSE diff payloads so chat responses are never interrupted
    }
  };

  const handleChunk = (chunk: Buffer | string) => {
    if (disposed) return;
    buffer += chunk.toString();

    if (buffer.length > MAX_LINE_BUFFER_CHARS) {
      buffer = '';
      currentEventName = '';
      currentDataLines = [];
      return;
    }

    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const rawLine = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

      if (line === '') {
        flushEventBlock();
      } else if (line.startsWith(':')) {
        // SSE keepalive comment
      } else if (line.startsWith('event:')) {
        currentEventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        const value = line.slice('data:'.length);
        currentDataLines.push(value.startsWith(' ') ? value.slice(1) : value);
      }

      newlineIndex = buffer.indexOf('\n');
    }
  };

  try {
    const streamUrl = new URL(`${gatewayBase}/diffs/stream`);
    if (options.workspaceId) {
      streamUrl.searchParams.set('workspaceId', options.workspaceId);
    }

    const transport = streamUrl.protocol === 'https:' ? https : http;
    req = transport.request(
      streamUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
      },
      (incoming) => {
        if (disposed || incoming.statusCode !== 200) {
          incoming.resume();
          incoming.destroy();
          cleanup();
          return;
        }
        res = incoming;
        res.on('data', handleChunk);
        res.on('end', cleanup);
        res.on('error', cleanup);
      }
    );

    req.on('error', cleanup);
    req.end();
  } catch {
    cleanup();
  }

  return {
    drainAndDispose: () => {
      flushEventBlock();
      const collected = events;
      events = [];
      totalPatchChars = 0;
      cleanup();
      return collected;
    },
    dispose: () => {
      events = [];
      totalPatchChars = 0;
      cleanup();
    },
  };
}
