import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Download,
  Link2,
  Play,
  RefreshCw,
  Server,
  Settings,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import { BridgeProfile, DesktopConfig, DesktopSnapshot } from 'interfaces';
import { BridgesView } from './components/BridgesView';
import { ConnectionsView } from './components/ConnectionsView';
import { LogsView } from './components/LogsView';
import { ServicesView } from './components/ServicesView';
import { SettingsView } from './components/SettingsView';

type TabKey = 'services' | 'bridges' | 'connections' | 'logs' | 'settings';

export function App() {
  const bridgeAvailable = typeof window !== 'undefined' && Boolean(window.browcall);
  const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('services');
  const [selectedLogSource, setSelectedLogSource] = useState<string>('gpt-auto-api');
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [globalBusy, setGlobalBusy] = useState(false);

  useEffect(() => {
    if (!bridgeAvailable) return;
    let mounted = true;
    void window.browcall.getSnapshot().then((initial) => {
      if (mounted) setSnapshot(initial);
    });
    const unsub = window.browcall.onSnapshot((next) => {
      setSnapshot(next);
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, [bridgeAvailable]);

  if (!bridgeAvailable) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-3">
          <div className="flex items-center gap-2 text-amber-400 font-mono text-sm font-bold">
            <AlertTriangle className="w-4 h-4" />
            Electron Preload Bridge Unavailable
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            The Browcall Desktop UI requires the Electron preload IPC bridge (
            <code className="font-mono text-cyan-300">window.browcall</code>). If you opened{' '}
            <code className="font-mono text-cyan-300">http://127.0.0.1:4310</code> in a standard web
            browser, use the Electron window launched by{' '}
            <code className="font-mono text-cyan-300">npm run serve:desktop</code> instead.
          </p>
        </div>
      </div>
    );
  }

  const withBusy = async (id: string, fn: () => Promise<DesktopSnapshot>) => {
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      const next = await fn();
      setSnapshot(next);
    } finally {
      setBusyIds((prev) => {
        const copy = new Set(prev);
        copy.delete(id);
        return copy;
      });
    }
  };

  const handleStartAll = async () => {
    setGlobalBusy(true);
    try {
      const next = await window.browcall.startAll();
      setSnapshot(next);
    } finally {
      setGlobalBusy(false);
    }
  };

  const handleStopAll = async () => {
    setGlobalBusy(true);
    try {
      const next = await window.browcall.stopAll();
      setSnapshot(next);
    } finally {
      setGlobalBusy(false);
    }
  };

  const handleSaveConfig = async (cfg: DesktopConfig) => {
    const next = await window.browcall.saveConfig(cfg);
    setSnapshot(next);
  };

  const handleUpsertBridge = async (
    bridge: BridgeProfile,
    options?: { generateConfig?: boolean }
  ) => {
    const next = await window.browcall.upsertBridge(bridge, options);
    setSnapshot(next);
  };

  const handleRemoveBridge = async (bridgeId: string) => {
    const next = await window.browcall.removeBridge(bridgeId);
    setSnapshot(next);
  };

  const handleSyncAutoStart = async () => {
    await window.browcall.syncAutoStart();
    const next = await window.browcall.getSnapshot();
    setSnapshot(next);
  };

  const handleInstallCli = async () => {
    const next = await window.browcall.installCli();
    setSnapshot(next);
  };

  const openLogsFor = (sourceId: string) => {
    setSelectedLogSource(sourceId);
    setActiveTab('logs');
  };

  if (!snapshot) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center font-mono text-xs">
        Initializing Browcall Control Center...
      </div>
    );
  }

  const runningCount = snapshot.services.filter((s) => s.status === 'running').length;
  const totalCount = snapshot.services.length;

  const navItems: Array<{ key: TabKey; label: string; icon: React.ReactNode; badge?: string }> = [
    { key: 'services', label: 'Services', icon: <Server className="w-4 h-4" /> },
    {
      key: 'bridges',
      label: 'MCP Bridges',
      icon: <Wrench className="w-4 h-4" />,
      badge: String(snapshot.config.bridges.length),
    },
    {
      key: 'connections',
      label: 'Connections',
      icon: <Link2 className="w-4 h-4" />,
      badge: String(
        (snapshot.apiHealth?.activeConnectionsCount || 0) +
          (snapshot.gatewayBridges?.count || 0)
      ),
    },
    { key: 'logs', label: 'Logs', icon: <Terminal className="w-4 h-4" /> },
    { key: 'settings', label: 'Settings & Boot', icon: <Settings className="w-4 h-4" /> },
  ];

  return (
    <div className="h-screen overflow-hidden bg-slate-950 text-slate-100 flex">
      {/* Sidebar */}
      <aside className="w-60 shrink-0 h-full overflow-hidden bg-slate-900/70 border-r border-slate-800/90 flex flex-col p-4 pt-8">
        <div className="flex-1 min-h-0 overflow-y-auto space-y-6 pr-1">
          <div className="px-2">
            <div className="flex items-center gap-2">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  runningCount > 0
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.7)]'
                    : 'bg-cyan-400'
                }`}
              />
              <span className="font-mono text-sm font-bold tracking-wider text-slate-100">
                BROWCALL
              </span>
            </div>
            <div className="mt-1 text-[11px] font-mono text-slate-500">
              {runningCount}/{totalCount} services running
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveTab(item.key)}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                    active
                      ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    {item.icon}
                    {item.label}
                  </span>
                  {item.badge !== undefined && (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="shrink-0 space-y-2 pt-4 mt-4 border-t border-slate-800">
          <button
            type="button"
            disabled={globalBusy}
            onClick={handleStartAll}
            className="w-full py-2 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-mono text-xs font-bold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            Start All
          </button>
          <button
            type="button"
            disabled={globalBusy}
            onClick={handleStopAll}
            className="w-full py-2 px-3 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 font-mono text-xs font-bold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Square className="w-3.5 h-3.5" />
            Stop All
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
        <header className="h-14 shrink-0 border-b border-slate-800/90 px-6 flex items-center justify-between bg-slate-950/80 backdrop-blur">
          <div className="flex items-center gap-2.5">
            <Activity className="w-4 h-4 text-cyan-400" />
            <h1 className="text-sm font-semibold text-slate-100 capitalize">
              {navItems.find((i) => i.key === activeTab)?.label}
            </h1>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono text-slate-500">
              CLI:{' '}
              {snapshot.cliInstallState.status === 'installing'
                ? 'installing (npm)...'
                : `${snapshot.cliInfo.cliSource}${snapshot.cliInfo.cliVersion ? ` v${snapshot.cliInfo.cliVersion}` : ''}`}{' '}
              • OS: {snapshot.autostart.mechanism}
            </span>
            <button
              type="button"
              onClick={() => void window.browcall.getSnapshot().then(setSnapshot)}
              className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-400 hover:text-slate-200"
              title="Refresh now"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-4">
          {snapshot.cliInstallState.status === 'installing' && (
            <div className="bg-cyan-950/40 border border-cyan-700/50 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-cyan-200">
              <div className="flex items-start gap-3 min-w-0">
                <RefreshCw className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5 animate-spin" />
                <div className="min-w-0">
                  <div className="font-semibold">
                    Installing {snapshot.cliInstallState.packageName} via npm...
                  </div>
                  <div className="text-cyan-300/80 mt-0.5 font-mono truncate">
                    {snapshot.cliInstallState.message || snapshot.cliInstallState.installDir}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openLogsFor('cli-installer')}
                className="px-3 py-1.5 rounded-lg bg-slate-900 border border-cyan-700/50 hover:border-cyan-500 text-xs font-mono text-cyan-300 inline-flex items-center gap-1.5 shrink-0"
              >
                <Terminal className="w-3.5 h-3.5" />
                Install Logs
              </button>
            </div>
          )}

          {!snapshot.cliInfo.cliExists && snapshot.cliInstallState.status !== 'installing' && (
            <div className="bg-amber-950/40 border border-amber-700/50 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
              <div className="flex items-start gap-3 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="font-semibold">
                    {snapshot.cliInstallState.status === 'error'
                      ? 'interface-cli not found — npm install failed'
                      : 'interface-cli not found'}
                  </div>
                  <div className="text-amber-300/80 mt-0.5 font-mono break-all">
                    {snapshot.cliInstallState.status === 'error' && snapshot.cliInstallState.lastError
                      ? snapshot.cliInstallState.lastError
                      : `Install ${snapshot.cliInstallState.packageName} via npm, run \`yarn build:all:apps\`, or set a custom path in Settings & Boot.`}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleInstallCli()}
                  className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  {snapshot.cliInstallState.status === 'error'
                    ? 'Retry npm Install'
                    : 'Install via npm'}
                </button>
                {snapshot.cliInstallState.status === 'error' && (
                  <button
                    type="button"
                    onClick={() => openLogsFor('cli-installer')}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 hover:border-slate-600 text-xs font-mono text-slate-200 inline-flex items-center gap-1.5"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    Logs
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab('settings')}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 hover:border-slate-600 text-xs font-mono text-slate-200"
                >
                  Settings
                </button>
              </div>
            </div>
          )}

          {activeTab === 'services' && (
            <ServicesView
              snapshot={snapshot}
              busyIds={busyIds}
              onStart={(id) => void withBusy(id, () => window.browcall.startService(id))}
              onStop={(id) => void withBusy(id, () => window.browcall.stopService(id))}
              onRestart={(id) => void withBusy(id, () => window.browcall.restartService(id))}
              onGenerateNgrok={(regenerate) =>
                void withBusy('mcp-gateway-ngrok', () =>
                  window.browcall.generateGatewayNgrokUrl({ regenerate })
                )
              }
              onStopNgrok={() =>
                void withBusy('mcp-gateway-ngrok', () => window.browcall.stopGatewayNgrokTunnel())
              }
              onSaveConfig={handleSaveConfig}
              onOpenLogs={openLogsFor}
              onNavigateTab={setActiveTab}
            />
          )}

          {activeTab === 'bridges' && (
            <BridgesView
              snapshot={snapshot}
              busyIds={busyIds}
              onStart={(id) => void withBusy(id, () => window.browcall.startService(id))}
              onStop={(id) => void withBusy(id, () => window.browcall.stopService(id))}
              onRestart={(id) => void withBusy(id, () => window.browcall.restartService(id))}
              onUpsertBridge={handleUpsertBridge}
              onRemoveBridge={handleRemoveBridge}
              onOpenLogs={openLogsFor}
            />
          )}

          {activeTab === 'connections' && <ConnectionsView snapshot={snapshot} />}

          {activeTab === 'logs' && (
            <LogsView
              snapshot={snapshot}
              selectedSourceId={selectedLogSource}
              onSelectSourceId={setSelectedLogSource}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              snapshot={snapshot}
              onSaveConfig={handleSaveConfig}
              onSyncAutoStart={handleSyncAutoStart}
              onInstallCli={handleInstallCli}
              onOpenLogs={openLogsFor}
            />
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
