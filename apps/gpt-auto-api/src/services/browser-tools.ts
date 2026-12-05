import { CommuteEvent } from 'interfaces';
import { getWebsocketServerInstance, TabTargetFilter } from './websocket';

export interface McpToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const BROWSER_INSPECTOR_TOOLS: McpToolSpec[] = [
  {
    name: 'browcall_list_tabs',
    description:
      'List all AI browser tabs currently connected to Browcall (tabId, connectionId, host, url, title). Call this first if multiple tabs are open.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'browcall_read_tab_html',
    description:
      'Inspect a connected browser tab: returns compact sanitized HTML, interactive DOM elements (inputs, buttons, testids, suggested selectors), current selector config, and live selector health counts.',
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
          description: 'Optional CSS selector to scope the returned HTML excerpt (up to 3 matching elements)',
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
      'Run a live CSS selector health check on a connected browser tab and optionally test a candidate CSS selector string or fallback array without saving.',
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
          description: 'Use "update" (default) to set selectors, or "reset" to restore provider defaults',
        },
        fieldKey: {
          type: 'string',
          description: 'Single selector field key to update (used with value)',
        },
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
          description: 'Map of selector fieldKey -> CSS selector (string or string[]) to update in bulk',
        },
      },
    },
  },
];

function extractTarget(args: Record<string, unknown>): TabTargetFilter {
  return {
    tabId: typeof args.tabId === 'number' ? args.tabId : undefined,
    connectionId: typeof args.connectionId === 'string' ? args.connectionId : undefined,
    host: typeof args.host === 'string' ? args.host : undefined,
  };
}

export async function inspectTabDom(args: Record<string, unknown>) {
  const wsServer = getWebsocketServerInstance();
  const target = extractTarget(args);
  return wsServer.sendControlRequest(
    target,
    CommuteEvent.DomInspect,
    CommuteEvent.DomInspectResponse,
    {
      selector: typeof args.selector === 'string' ? args.selector : undefined,
      maxHtmlLength: typeof args.maxHtmlLength === 'number' ? args.maxHtmlLength : undefined,
      includeInteractive:
        typeof args.includeInteractive === 'boolean' ? args.includeInteractive : undefined,
      candidateSelector: args.candidateSelector,
    }
  );
}

export async function updateTabSelectors(args: Record<string, unknown>) {
  const wsServer = getWebsocketServerInstance();
  const target = extractTarget(args);
  return wsServer.sendControlRequest(
    target,
    CommuteEvent.SelectorUpdate,
    CommuteEvent.SelectorUpdateResponse,
    {
      action: args.action === 'reset' ? 'reset' : 'update',
      fieldKey: typeof args.fieldKey === 'string' ? args.fieldKey : undefined,
      value: args.value,
      selectors: args.selectors,
    }
  );
}

export async function executeBrowserInspectorTool(
  name: string,
  rawArgs: Record<string, unknown> = {}
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const wsServer = getWebsocketServerInstance();

  switch (name) {
    case 'browcall_list_tabs': {
      const tabs = wsServer.getConnectedTabs();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: tabs.length, tabs }, null, 2),
          },
        ],
      };
    }

    case 'browcall_read_tab_html': {
      const result = await inspectTabDom(rawArgs);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }

    case 'browcall_test_tab_selectors': {
      const result = await inspectTabDom({
        ...rawArgs,
        includeInteractive: false,
        maxHtmlLength: 500,
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                tabId: result.tabId,
                host: result.host,
                url: result.url,
                health: result.health,
                candidateTest: result.candidateTest,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case 'browcall_update_tab_selectors': {
      const result = await updateTabSelectors(rawArgs);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }

    default:
      throw new Error(`Unknown browser inspector tool: ${name}`);
  }
}
