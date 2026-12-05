import { McpTool } from '../types';

export const BUILTIN_BROWSER_TOOLS: McpTool[] = [
  {
    name: 'browcall_list_tabs',
    description:
      'List all AI browser tabs currently connected to Browcall (tabId, connectionId, host, url, title).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'browcall_read_tab_html',
    description:
      'Inspect a connected browser tab: returns compact sanitized HTML, interactive DOM elements, current selector config, and live selector health counts.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Chrome tab ID from browcall_list_tabs' },
        connectionId: { type: 'string', description: 'WebSocket connection ID' },
        host: {
          type: 'string',
          description: 'Provider host (e.g. chatgpt.com, claude.ai, gemini.google.com, perplexity.ai)',
        },
        selector: {
          type: 'string',
          description: 'Optional CSS selector to scope the returned HTML excerpt',
        },
        maxHtmlLength: {
          type: 'number',
          description: 'Maximum characters for htmlExcerpt (default 12000, max 50000)',
        },
        includeInteractive: {
          type: 'boolean',
          description: 'Include summarized interactive/semantic elements list (default true)',
        },
      },
    },
  },
  {
    name: 'browcall_test_tab_selectors',
    description:
      'Run a live CSS selector health check on a connected browser tab and optionally test a candidate CSS selector string or array without saving.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Chrome tab ID' },
        connectionId: { type: 'string', description: 'WebSocket connection ID' },
        host: { type: 'string', description: 'Provider host' },
        candidateSelector: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
          description: 'Optional CSS selector or fallback array to test live against the tab DOM',
        },
      },
    },
  },
  {
    name: 'browcall_update_tab_selectors',
    description:
      'Update (or reset) CSS selectors for a connected browser tab. Persists into extension storage, hot-reloads the content script immediately, and returns updated match counts.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Chrome tab ID' },
        connectionId: { type: 'string', description: 'WebSocket connection ID' },
        host: { type: 'string', description: 'Provider host' },
        action: {
          type: 'string',
          enum: ['update', 'reset'],
          description: 'Use "update" (default) or "reset"',
        },
        fieldKey: { type: 'string', description: 'Single selector field key to update' },
        value: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
          description: 'New CSS selector string or fallback array for fieldKey',
        },
        selectors: {
          type: 'object',
          additionalProperties: {
            oneOf: [
              { type: 'string' },
              { type: 'array', items: { type: 'string' } },
            ],
          },
          description: 'Map of selector fieldKey -> CSS selector (string or string[])',
        },
      },
    },
  },
];

const BUILTIN_TOOL_NAMES = new Set(BUILTIN_BROWSER_TOOLS.map((t) => t.name));

export function isBuiltinBrowserTool(name: string | undefined): boolean {
  return Boolean(name && BUILTIN_TOOL_NAMES.has(name));
}

function getApiBaseUrl(): string {
  if (process.env.GPT_AUTO_API_URL) {
    return process.env.GPT_AUTO_API_URL.replace(/\/+$/, '');
  }
  const port = process.env.GPT_AUTO_API_PORT || '8766';
  return `http://127.0.0.1:${port}`;
}

async function callApi(path: string, method: 'GET' | 'POST', body?: Record<string, unknown>) {
  const url = `${getApiBaseUrl()}${path}`;
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
  });

  const data = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok || data?.ok === false) {
    throw new Error(data?.error || `gpt-auto-api returned HTTP ${response.status}`);
  }
  return data;
}

export async function executeBuiltinBrowserTool(
  name: string,
  args: Record<string, unknown> = {}
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  switch (name) {
    case 'browcall_list_tabs': {
      const data = await callApi('/v1/browser/tabs', 'GET');
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }

    case 'browcall_read_tab_html': {
      const data = await callApi('/v1/browser/inspect', 'POST', args);
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }

    case 'browcall_test_tab_selectors': {
      const data = await callApi('/v1/browser/inspect', 'POST', {
        ...args,
        includeInteractive: false,
        maxHtmlLength: 500,
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                tabId: data.tabId,
                host: data.host,
                url: data.url,
                health: data.health,
                candidateTest: data.candidateTest,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case 'browcall_update_tab_selectors': {
      const data = await callApi('/v1/browser/selectors', 'POST', args);
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }

    default:
      throw new Error(`Unknown built-in browser tool: ${name}`);
  }
}
