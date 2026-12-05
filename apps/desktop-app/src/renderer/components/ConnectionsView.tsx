import React, { useMemo, useState } from 'react';
import { BookOpen, Check, Copy, Globe, Link2, Search, Wrench } from 'lucide-react';
import { DesktopSnapshot } from 'interfaces';
import { ConnectionSetupDocs } from './ConnectionSetupDocs';

interface ConnectionsViewProps {
  snapshot: DesktopSnapshot;
}

type ConnectionsSubTab = 'live' | 'setup';

const WS_READY_STATES: Record<number, { label: string; cls: string }> = {
  0: { label: 'CONNECTING', cls: 'text-amber-300 bg-amber-950/60 border-amber-800/60' },
  1: { label: 'OPEN', cls: 'text-emerald-300 bg-emerald-950/60 border-emerald-800/60' },
  2: { label: 'CLOSING', cls: 'text-amber-300 bg-amber-950/60 border-amber-800/60' },
  3: { label: 'CLOSED', cls: 'text-rose-300 bg-rose-950/60 border-rose-800/60' },
};

export const ConnectionsView: React.FC<ConnectionsViewProps> = ({ snapshot }) => {
  const { config, apiHealth, gatewayBridges, ngrokUrl } = snapshot;
  const [subTab, setSubTab] = useState<ConnectionsSubTab>('live');
  const [toolSearch, setToolSearch] = useState('');
  const [selectedToolName, setSelectedToolName] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, text: string) => {
    await window.browcall.copyText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const aggregatedTools = gatewayBridges?.aggregatedTools || [];
  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    if (!q) return aggregatedTools;
    return aggregatedTools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        (t.serverName || '').toLowerCase().includes(q)
    );
  }, [aggregatedTools, toolSearch]);

  const selectedTool = useMemo(
    () => aggregatedTools.find((t) => t.name === selectedToolName) || filteredTools[0] || null,
    [aggregatedTools, filteredTools, selectedToolName]
  );

  const browserConnections = apiHealth?.connections || [];
  const connectedBridges = gatewayBridges?.bridges || [];
  const mcpBase = ngrokUrl || `http://localhost:${config.gateway.httpPort}`;

  return (
    <div className="space-y-5">
      {/* Connections Sub-Tab Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
        <button
          type="button"
          onClick={() => setSubTab('live')}
          className={`px-3.5 py-2 rounded-lg text-xs font-mono inline-flex items-center gap-2 transition-colors ${
            subTab === 'live'
              ? 'bg-cyan-500/20 border border-cyan-500/50 text-cyan-300 font-semibold'
              : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Link2 className="w-3.5 h-3.5" />
          Live Connections &amp; Tools ({browserConnections.length + connectedBridges.length})
        </button>

        <button
          type="button"
          onClick={() => setSubTab('setup')}
          className={`px-3.5 py-2 rounded-lg text-xs font-mono inline-flex items-center gap-2 transition-colors ${
            subTab === 'setup'
              ? 'bg-cyan-500/20 border border-cyan-500/50 text-cyan-300 font-semibold'
              : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          Setup Config &amp; Docs (cURL, Claude Code, Codex, Gemini)
        </button>
      </div>

      {subTab === 'setup' ? (
        <ConnectionSetupDocs snapshot={snapshot} />
      ) : (
        <div className="space-y-6">
          {/* Quick Endpoints */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4">
            <div className="text-xs font-mono uppercase tracking-wider text-slate-400 mb-3">
              Client Connection Endpoints
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {[
                {
                  key: 'openai',
                  label: 'GPT Auto API (OpenAI /v1)',
                  url: `http://localhost:${config.api.httpPort}/v1`,
                },
                {
                  key: 'anthropic',
                  label: 'GPT Auto API (Claude /v1/messages)',
                  url: `http://localhost:${config.api.httpPort}`,
                },
                {
                  key: 'mcp-http',
                  label: 'MCP Gateway (Streamable HTTP)',
                  url: `${mcpBase}/mcp`,
                },
                {
                  key: 'mcp-sse',
                  label: 'MCP Gateway (SSE Transport)',
                  url: `${mcpBase}/sse`,
                },
              ].map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-[10px] font-mono uppercase text-slate-500">
                      {item.label}
                    </div>
                    <div className="text-xs font-mono text-cyan-300 truncate">{item.url}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(item.key, item.url)}
                    className="ml-2 px-2 py-1 rounded bg-slate-900 border border-slate-800 hover:border-slate-700 text-[11px] font-mono text-slate-300 inline-flex items-center gap-1 shrink-0"
                  >
                    {copiedKey === item.key ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    Copy
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Browser Extension Connections */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-cyan-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Chrome Extension Connections ({browserConnections.length})
                </h3>
              </div>
              <span className="text-xs font-mono text-slate-400">
                WS :{config.api.wsPort} {apiHealth ? '• API Online' : '• API Offline'}
              </span>
            </div>

            {browserConnections.length === 0 ? (
              <div className="bg-slate-950/70 border border-slate-800/80 rounded-lg p-4 text-xs text-slate-400">
                {apiHealth
                  ? 'No browser chat tabs are currently pinned. Open ChatGPT, Claude, Gemini, or Perplexity and click "Pin Tab" in the Browcall Extension.'
                  : 'gpt-auto-api is stopped. Start it to accept browser extension WebSocket connections.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="text-[10px] uppercase text-slate-500 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Connection ID</th>
                      <th className="py-2 px-3">Socket State</th>
                      <th className="py-2 px-3">Context Cached</th>
                      <th className="py-2 px-3">In-Flight</th>
                      <th className="py-2 pl-3">Queued</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {browserConnections.map((conn) => {
                      const rs = WS_READY_STATES[conn.readyState] || {
                        label: String(conn.readyState),
                        cls: 'text-slate-300 bg-slate-900 border-slate-700',
                      };
                      return (
                        <tr key={conn.id} className="text-slate-200">
                          <td className="py-2 pr-3 text-cyan-300">{conn.id}</td>
                          <td className="py-2 px-3">
                            <span className={`px-1.5 py-0.5 rounded border text-[10px] ${rs.cls}`}>
                              {rs.label}
                            </span>
                          </td>
                          <td className="py-2 px-3">
                            {conn.contextInitialized ? (
                              <span className="text-emerald-400">Yes</span>
                            ) : (
                              <span className="text-slate-500">No</span>
                            )}
                          </td>
                          <td className="py-2 px-3">{conn.inFlightCount}</td>
                          <td className="py-2 pl-3">{conn.queuedCount}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Gateway Connected Bridges */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Gateway Bridge Connections ({connectedBridges.length})
                </h3>
              </div>
              <span className="text-xs font-mono text-slate-400">
                WS :{config.gateway.wsPort}{' '}
                {gatewayBridges ? '• Gateway Online' : '• Gateway Offline'}
              </span>
            </div>

            {connectedBridges.length === 0 ? (
              <div className="bg-slate-950/70 border border-slate-800/80 rounded-lg p-4 text-xs text-slate-400">
                {gatewayBridges
                  ? 'No local-mcp-bridge clients are currently connected to mcp-gateway.'
                  : 'mcp-gateway is stopped. Start it to inspect active bridges and aggregated tools.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="text-[10px] uppercase text-slate-500 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Client / Workspace</th>
                      <th className="py-2 px-3">Bridge ID</th>
                      <th className="py-2 px-3">Connection ID</th>
                      <th className="py-2 px-3">Tools</th>
                      <th className="py-2 pl-3">Connected At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {connectedBridges.map((b) => (
                      <tr key={b.connectionId} className="text-slate-200">
                        <td className="py-2 pr-3">
                          <div className="font-semibold text-slate-100">
                            {b.clientName || 'Bridge'}
                          </div>
                          <div className="text-[10px] text-cyan-400">
                            workspaceId: {b.workspaceId || '—'}
                          </div>
                        </td>
                        <td className="py-2 px-3">{b.bridgeId}</td>
                        <td className="py-2 px-3 text-slate-400">{b.connectionId}</td>
                        <td className="py-2 px-3 text-emerald-400">{b.tools.length}</td>
                        <td className="py-2 pl-3 text-slate-400">
                          {new Date(b.connectedAt).toLocaleTimeString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Aggregated Tools Catalog */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Wrench className="w-4 h-4 text-indigo-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Aggregated Gateway Tools ({aggregatedTools.length})
                </h3>
              </div>
              <div className="relative w-full sm:w-72">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={toolSearch}
                  onChange={(e) => setToolSearch(e.target.value)}
                  placeholder="Filter tools or workspace..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>

            {filteredTools.length === 0 ? (
              <div className="bg-slate-950/70 border border-slate-800/80 rounded-lg p-4 text-xs text-slate-400">
                No aggregated tools match the current filter.
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
                  {filteredTools.map((tool) => {
                    const isSelected = selectedTool?.name === tool.name;
                    return (
                      <button
                        key={tool.name}
                        type="button"
                        onClick={() => setSelectedToolName(tool.name)}
                        className={`w-full text-left px-3 py-2 rounded-lg border transition-colors ${
                          isSelected
                            ? 'bg-cyan-950/40 border-cyan-500/60'
                            : 'bg-slate-950/70 border-slate-800/80 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-mono font-semibold text-cyan-300 truncate">
                            {tool.name}
                          </span>
                          {tool.serverName && (
                            <span className="text-[10px] font-mono text-slate-400 bg-slate-900 border border-slate-800 px-1.5 py-0.5 rounded shrink-0">
                              {tool.serverName}
                            </span>
                          )}
                        </div>
                        {tool.description && (
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">
                            {tool.description}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 max-h-72 overflow-y-auto">
                  {selectedTool ? (
                    <div className="space-y-2">
                      <div className="text-xs font-mono font-bold text-slate-100">
                        {selectedTool.name}
                      </div>
                      {selectedTool.description && (
                        <p className="text-xs text-slate-400">{selectedTool.description}</p>
                      )}
                      <div className="text-[10px] font-mono uppercase text-slate-500 pt-1">
                        Input Schema
                      </div>
                      <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-all">
                        {JSON.stringify(selectedTool.inputSchema || {}, null, 2)}
                      </pre>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500">Select a tool to inspect schema.</div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
