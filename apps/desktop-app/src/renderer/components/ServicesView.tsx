import React, { useState } from 'react';
import {
  Check,
  Copy,
  Globe,
  Play,
  RotateCw,
  Server,
  Sliders,
  Square,
  Terminal,
  Zap,
} from 'lucide-react';
import { DesktopConfig, DesktopSnapshot } from 'interfaces';
import { OwnerBadge, StatusBadge, formatUptime } from './StatusBadge';

interface ServicesViewProps {
  snapshot: DesktopSnapshot;
  busyIds: Set<string>;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onRestart: (id: string) => void;
  onGenerateNgrok: (regenerate?: boolean) => void;
  onStopNgrok: () => void;
  onSaveConfig: (config: DesktopConfig) => Promise<void>;
  onOpenLogs: (sourceId: string) => void;
  onNavigateTab: (tab: 'services' | 'bridges' | 'connections' | 'logs' | 'settings') => void;
}

export const ServicesView: React.FC<ServicesViewProps> = ({
  snapshot,
  busyIds,
  onStart,
  onStop,
  onRestart,
  onGenerateNgrok,
  onStopNgrok,
  onSaveConfig,
  onOpenLogs,
  onNavigateTab,
}) => {
  const { config, services, apiHealth, gatewayHealth, gatewayBridges, ngrokUrl, ngrokError } =
    snapshot;
  const ngrokBusy = busyIds.has('mcp-gateway-ngrok');
  const apiState = services.find((s) => s.id === 'gpt-auto-api');
  const gwState = services.find((s) => s.id === 'mcp-gateway');
  const bridgeStates = services.filter((s) => s.kind === 'local-mcp-bridge');
  const runningBridges = bridgeStates.filter((b) => b.status === 'running').length;

  const [editingApi, setEditingApi] = useState(false);
  const [apiHttpPort, setApiHttpPort] = useState(String(config.api.httpPort));
  const [apiWsPort, setApiWsPort] = useState(String(config.api.wsPort));

  const [editingGw, setEditingGw] = useState(false);
  const [gwHttpPort, setGwHttpPort] = useState(String(config.gateway.httpPort));
  const [gwWsPort, setGwWsPort] = useState(String(config.gateway.wsPort));
  const [ngrokEnabled, setNgrokEnabled] = useState(config.gateway.ngrokEnabled);
  const [ngrokAuthtoken, setNgrokAuthtoken] = useState(config.gateway.ngrokAuthtoken || '');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, text: string) => {
    await window.browcall.copyText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const toggleAutoStart = async (target: 'api' | 'gateway', value: boolean) => {
    const next: DesktopConfig = {
      ...config,
      api: target === 'api' ? { ...config.api, autoStart: value } : config.api,
      gateway: target === 'gateway' ? { ...config.gateway, autoStart: value } : config.gateway,
    };
    await onSaveConfig(next);
  };

  const saveApiSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const httpPort = Number(apiHttpPort);
    const wsPort = Number(apiWsPort);
    if (!Number.isInteger(httpPort) || !Number.isInteger(wsPort)) return;
    await onSaveConfig({
      ...config,
      api: { ...config.api, httpPort, wsPort },
    });
    setEditingApi(false);
  };

  const saveGatewaySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const httpPort = Number(gwHttpPort);
    const wsPort = Number(gwWsPort);
    if (!Number.isInteger(httpPort) || !Number.isInteger(wsPort)) return;
    await onSaveConfig({
      ...config,
      gateway: {
        ...config.gateway,
        httpPort,
        wsPort,
        ngrokEnabled,
        ngrokAuthtoken: ngrokAuthtoken.trim() || undefined,
      },
    });
    setEditingGw(false);
  };

  const totalTools = gatewayBridges?.aggregatedTools?.length || 0;
  const activeTabs = apiHealth?.activeConnectionsCount || 0;
  const activeGwBridges = gatewayHealth?.activeBridgesCount || 0;

  return (
    <div className="space-y-6">
      {/* Top KPI summary */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigateTab('connections')}
          className="text-left bg-slate-900/70 hover:bg-slate-900 border border-slate-800 rounded-xl p-4 transition-colors"
        >
          <div className="text-[11px] font-mono uppercase text-slate-400">Browser Tabs</div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-cyan-400">{activeTabs}</div>
          <div className="mt-1 text-xs text-slate-500">Pinned to WS :{config.api.wsPort}</div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('bridges')}
          className="text-left bg-slate-900/70 hover:bg-slate-900 border border-slate-800 rounded-xl p-4 transition-colors"
        >
          <div className="text-[11px] font-mono uppercase text-slate-400">Configured Bridges</div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-emerald-400">
            {runningBridges}/{bridgeStates.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">Running locally via CLI</div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('connections')}
          className="text-left bg-slate-900/70 hover:bg-slate-900 border border-slate-800 rounded-xl p-4 transition-colors"
        >
          <div className="text-[11px] font-mono uppercase text-slate-400">Gateway Connections</div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-indigo-400">
            {activeGwBridges}
          </div>
          <div className="mt-1 text-xs text-slate-500">Registered on :{config.gateway.wsPort}</div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab('connections')}
          className="text-left bg-slate-900/70 hover:bg-slate-900 border border-slate-800 rounded-xl p-4 transition-colors"
        >
          <div className="text-[11px] font-mono uppercase text-slate-400">Aggregated Tools</div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-slate-100">{totalTools}</div>
          <div className="mt-1 text-xs text-slate-500">Exposed via /mcp &amp; /sse</div>
        </button>
      </div>

      {/* Core services */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* GPT Auto API Card */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                  <Zap className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                    gpt-auto-api
                    {apiState && <StatusBadge status={apiState.status} />}
                    {apiState && <OwnerBadge owner={apiState.owner} />}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    OpenAI, Anthropic &amp; SSE API bridged to Chrome Extension tabs
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setApiHttpPort(String(config.api.httpPort));
                  setApiWsPort(String(config.api.wsPort));
                  setEditingApi((v) => !v);
                }}
                className="p-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-400 hover:text-slate-100 hover:border-slate-700"
                title="Configure ports"
              >
                <Sliders className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-4 gap-2 mt-4">
              <div className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[10px] font-mono uppercase text-slate-500">HTTP Port</div>
                <div className="text-sm font-mono font-semibold text-cyan-400 mt-0.5">
                  :{config.api.httpPort}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[10px] font-mono uppercase text-slate-500">WS Port</div>
                <div className="text-sm font-mono font-semibold text-cyan-400 mt-0.5">
                  :{config.api.wsPort}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[10px] font-mono uppercase text-slate-500">PID</div>
                <div className="text-sm font-mono font-semibold text-slate-200 mt-0.5">
                  {apiState?.pid || '—'}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[10px] font-mono uppercase text-slate-500">Uptime</div>
                <div className="text-sm font-mono font-semibold text-slate-200 mt-0.5">
                  {formatUptime(apiState?.uptimeMs)}
                </div>
              </div>
            </div>

            {apiState?.lastError && (
              <div className="mt-3 text-xs font-mono text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-lg px-3 py-2">
                {apiState.lastError}
              </div>
            )}

            {editingApi && (
              <form
                onSubmit={saveApiSettings}
                className="mt-4 bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-3"
              >
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      HTTP Port
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={apiHttpPort}
                      onChange={(e) => setApiHttpPort(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      Extension WS Port
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={apiWsPort}
                      onChange={(e) => setApiWsPort(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingApi(false)}
                    className="px-3 py-1.5 text-xs font-mono rounded bg-slate-800 text-slate-300 hover:bg-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-3 py-1.5 text-xs font-mono font-semibold rounded bg-cyan-500 text-slate-950 hover:bg-cyan-400"
                  >
                    Save Config
                  </button>
                </div>
              </form>
            )}

            <div className="mt-4 flex items-center justify-between bg-slate-950/70 border border-slate-800/80 rounded-lg px-3 py-2">
              <span className="text-xs font-mono text-slate-400 truncate">
                http://localhost:{config.api.httpPort}/v1/chat/completions
              </span>
              <button
                type="button"
                onClick={() =>
                  handleCopy('api-url', `http://localhost:${config.api.httpPort}`)
                }
                className="text-xs font-mono text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 ml-2 shrink-0"
              >
                {copiedKey === 'api-url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                Copy Base
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800/80">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.api.autoStart}
                onChange={(e) => void toggleAutoStart('api', e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-cyan-500 focus:ring-cyan-500"
              />
              Auto-start on boot
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenLogs('gpt-auto-api')}
                className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs font-mono text-slate-300 inline-flex items-center gap-1.5"
              >
                <Terminal className="w-3.5 h-3.5" />
                Logs
              </button>
              {apiState?.status === 'running' ? (
                <>
                  <button
                    type="button"
                    disabled={busyIds.has('gpt-auto-api')}
                    onClick={() => onRestart('gpt-auto-api')}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Restart
                  </button>
                  <button
                    type="button"
                    disabled={busyIds.has('gpt-auto-api')}
                    onClick={() => onStop('gpt-auto-api')}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-xs font-mono text-rose-300 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busyIds.has('gpt-auto-api')}
                  onClick={() => onStart('gpt-auto-api')}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-mono font-bold text-slate-950 inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  Start
                </button>
              )}
            </div>
          </div>
        </div>

        {/* MCP Gateway Card */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                  <Server className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                    mcp-gateway
                    {gwState && <StatusBadge status={gwState.status} />}
                    {gwState && <OwnerBadge owner={gwState.owner} />}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Remote MCP Streamable HTTP &amp; SSE router for local-mcp-bridge clients
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setGwHttpPort(String(config.gateway.httpPort));
                  setGwWsPort(String(config.gateway.wsPort));
                  setNgrokEnabled(config.gateway.ngrokEnabled);
                  setNgrokAuthtoken(config.gateway.ngrokAuthtoken || '');
                  setEditingGw((v) => !v);
                }}
                className="p-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-400 hover:text-slate-100 hover:border-slate-700"
                title="Configure gateway & ngrok"
              >
                <Sliders className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-4 gap-2 mt-4">
              <div className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[10px] font-mono uppercase text-slate-500">HTTP Port</div>
                <div className="text-sm font-mono font-semibold text-indigo-400 mt-0.5">
                  :{config.gateway.httpPort}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[10px] font-mono uppercase text-slate-500">Bridge WS</div>
                <div className="text-sm font-mono font-semibold text-indigo-400 mt-0.5">
                  :{config.gateway.wsPort}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[10px] font-mono uppercase text-slate-500">PID</div>
                <div className="text-sm font-mono font-semibold text-slate-200 mt-0.5">
                  {gwState?.pid || '—'}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2">
                <div className="text-[10px] font-mono uppercase text-slate-500">Uptime</div>
                <div className="text-sm font-mono font-semibold text-slate-200 mt-0.5">
                  {formatUptime(gwState?.uptimeMs)}
                </div>
              </div>
            </div>

            {gwState?.lastError && (
              <div className="mt-3 text-xs font-mono text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-lg px-3 py-2">
                {gwState.lastError}
              </div>
            )}

            {editingGw && (
              <form
                onSubmit={saveGatewaySettings}
                className="mt-4 bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-3"
              >
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      HTTP Port
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={gwHttpPort}
                      onChange={(e) => setGwHttpPort(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      Bridge WS Port
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={gwWsPort}
                      onChange={(e) => setGwWsPort(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ngrokEnabled}
                      onChange={(e) => setNgrokEnabled(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-900 text-indigo-500"
                    />
                    Expose public HTTPS tunnel via ngrok
                  </label>
                </div>
                {ngrokEnabled && (
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                      Optional ngrok Authtoken
                    </label>
                    <input
                      type="password"
                      value={ngrokAuthtoken}
                      onChange={(e) => setNgrokAuthtoken(e.target.value)}
                      placeholder="Leave blank if already configured"
                      className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100"
                    />
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingGw(false)}
                    className="px-3 py-1.5 text-xs font-mono rounded bg-slate-800 text-slate-300 hover:bg-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-3 py-1.5 text-xs font-mono font-semibold rounded bg-indigo-500 text-white hover:bg-indigo-400"
                  >
                    Save Config
                  </button>
                </div>
              </form>
            )}

            <div className="mt-4 space-y-2">
              <div className="flex items-center justify-between bg-slate-950/70 border border-slate-800/80 rounded-lg px-3 py-2">
                <span className="text-xs font-mono text-slate-400 truncate">
                  http://localhost:{config.gateway.httpPort}/mcp
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('gw-mcp', `http://localhost:${config.gateway.httpPort}/mcp`)
                  }
                  className="text-xs font-mono text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1 ml-2 shrink-0"
                >
                  {copiedKey === 'gw-mcp' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  Copy /mcp
                </button>
              </div>

              {ngrokUrl ? (
                <div className="flex items-center justify-between gap-2 bg-emerald-950/30 border border-emerald-800/50 rounded-lg px-3 py-2">
                  <span className="text-xs font-mono text-emerald-300 truncate inline-flex items-center gap-1.5 min-w-0">
                    <Globe className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{ngrokUrl}/mcp</span>
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopy('ngrok-mcp', `${ngrokUrl}/mcp`)}
                      className="text-xs font-mono text-emerald-300 hover:text-emerald-200 inline-flex items-center gap-1"
                    >
                      {copiedKey === 'ngrok-mcp' ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      Copy Public
                    </button>
                    <button
                      type="button"
                      disabled={ngrokBusy}
                      onClick={() => onGenerateNgrok(true)}
                      className="p-1 rounded bg-slate-900/80 border border-emerald-800/60 hover:border-emerald-600 text-emerald-300 hover:text-emerald-200 disabled:opacity-50"
                      title="Regenerate ngrok URL"
                    >
                      <RotateCw className={`w-3 h-3 ${ngrokBusy ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      disabled={ngrokBusy}
                      onClick={() => onStopNgrok()}
                      className="p-1 rounded bg-rose-950/60 border border-rose-800/60 hover:border-rose-600 text-rose-300 hover:text-rose-200 disabled:opacity-50"
                      title="Stop ngrok tunnel"
                    >
                      <Square className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 bg-slate-950/70 border border-slate-800/80 rounded-lg px-3 py-2">
                  <span className="text-xs font-mono text-slate-400 truncate inline-flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    Public HTTPS tunnel (ngrok)
                  </span>
                  <button
                    type="button"
                    disabled={ngrokBusy || busyIds.has('mcp-gateway')}
                    onClick={() => onGenerateNgrok(false)}
                    className="px-2.5 py-1 rounded bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-xs font-mono text-indigo-300 hover:text-indigo-200 inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                  >
                    {ngrokBusy ? (
                      <RotateCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Globe className="w-3.5 h-3.5" />
                    )}
                    {ngrokBusy ? 'Generating...' : 'Generate ngrok URL'}
                  </button>
                </div>
              )}

              {ngrokError && !ngrokUrl && (
                <div className="text-xs font-mono text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-lg px-3 py-2 break-words">
                  {ngrokError}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800/80">
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.gateway.autoStart}
                onChange={(e) => void toggleAutoStart('gateway', e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-indigo-500 focus:ring-indigo-500"
              />
              Auto-start on boot
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenLogs('mcp-gateway')}
                className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs font-mono text-slate-300 inline-flex items-center gap-1.5"
              >
                <Terminal className="w-3.5 h-3.5" />
                Logs
              </button>
              {gwState?.status === 'running' ? (
                <>
                  <button
                    type="button"
                    disabled={busyIds.has('mcp-gateway')}
                    onClick={() => onRestart('mcp-gateway')}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Restart
                  </button>
                  <button
                    type="button"
                    disabled={busyIds.has('mcp-gateway')}
                    onClick={() => onStop('mcp-gateway')}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-xs font-mono text-rose-300 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busyIds.has('mcp-gateway')}
                  onClick={() => onStart('mcp-gateway')}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-mono font-bold text-slate-950 inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  Start
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
