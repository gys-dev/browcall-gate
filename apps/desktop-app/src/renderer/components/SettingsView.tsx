import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { DesktopConfig, DesktopSnapshot } from 'interfaces';

interface SettingsViewProps {
  snapshot: DesktopSnapshot;
  onSaveConfig: (config: DesktopConfig) => Promise<void>;
  onSyncAutoStart: () => Promise<void>;
  onInstallCli: () => Promise<void>;
  onOpenLogs: (sourceId: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  snapshot,
  onSaveConfig,
  onSyncAutoStart,
  onInstallCli,
  onOpenLogs,
}) => {
  const { config, autostart, cliInfo, cliInstallState } = snapshot;

  const [cliOverride, setCliOverride] = useState(config.cliPathOverride || '');
  const [nodeOverride, setNodeOverride] = useState(config.nodePathOverride || '');
  const [launchAtLogin, setLaunchAtLogin] = useState(config.app.launchAtLogin);
  const [minimizeToTray, setMinimizeToTray] = useState(config.app.minimizeToTray);
  const [startMinimized, setStartMinimized] = useState(config.app.startMinimized);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    setCliOverride(config.cliPathOverride || '');
    setNodeOverride(config.nodePathOverride || '');
    setLaunchAtLogin(config.app.launchAtLogin);
    setMinimizeToTray(config.app.minimizeToTray);
    setStartMinimized(config.app.startMinimized);
  }, [config]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      await onSaveConfig({
        ...config,
        cliPathOverride: cliOverride.trim() || undefined,
        nodePathOverride: nodeOverride.trim() || undefined,
        app: {
          launchAtLogin,
          minimizeToTray,
          startMinimized,
        },
      });
      setStatusMsg('Settings saved & OS auto-start units synchronized.');
    } catch (err: any) {
      setStatusMsg(err?.message || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleEnableLinger = async () => {
    const res = await window.browcall.enableLinuxLinger();
    setStatusMsg(res.message);
    await onSyncAutoStart();
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* interface-cli Resolution */}
      <form
        onSubmit={handleSave}
        className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              interface-cli &amp; Runtime Resolution
            </h3>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenLogs('cli-installer')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs font-mono text-slate-300 inline-flex items-center gap-1.5"
            >
              <Terminal className="w-3.5 h-3.5" />
              Install Logs
            </button>
            <button
              type="button"
              disabled={cliInstallState.status === 'installing'}
              onClick={() => void onInstallCli()}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold inline-flex items-center gap-1.5 disabled:opacity-50 ${
                cliInfo.cliExists
                  ? 'bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700'
                  : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950'
              }`}
            >
              {cliInstallState.status === 'installing' ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {cliInstallState.status === 'installing'
                ? 'Installing via npm...'
                : cliInfo.cliExists
                  ? 'Install / Update via npm'
                  : 'Install via npm'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
          <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] uppercase text-slate-500">Resolved interface-cli</div>
              {cliInfo.cliVersion && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-950/60 border border-cyan-800/60 text-cyan-300">
                  v{cliInfo.cliVersion}
                </span>
              )}
            </div>
            <div className="mt-1 text-cyan-300 break-all">
              {cliInfo.cliPath || `Not found (install ${cliInstallState.packageName} via npm or set override)`}
            </div>
            <div className="mt-1 text-[10px] text-slate-500">Source: {cliInfo.cliSource}</div>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
            <div className="text-[10px] uppercase text-slate-500">Resolved Node &amp; npm Runtime</div>
            <div className="mt-1 text-emerald-300 break-all">
              node: {cliInfo.nodePath || 'Not found'}
            </div>
            <div className="mt-1 text-slate-300 break-all">
              npm: {cliInfo.npmPath || 'Not found'}
            </div>
            <div className="mt-1 text-[10px] text-slate-500 truncate" title={cliInstallState.installDir}>
              Managed npm dir: {cliInstallState.installDir}
            </div>
          </div>
        </div>

        {cliInstallState.status !== 'idle' && (
          <div
            className={`text-xs font-mono rounded-lg px-3 py-2 flex items-center gap-2 border ${
              cliInstallState.status === 'error'
                ? 'text-rose-300 bg-rose-950/40 border-rose-800/60'
                : cliInstallState.status === 'installing'
                  ? 'text-cyan-300 bg-cyan-950/40 border-cyan-800/60'
                  : 'text-emerald-300 bg-emerald-950/40 border-emerald-800/60'
            }`}
          >
            {cliInstallState.status === 'installing' ? (
              <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
            ) : cliInstallState.status === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span className="break-all">
              {cliInstallState.status === 'error'
                ? cliInstallState.lastError || 'npm installation failed'
                : cliInstallState.message || 'CLI runtime updated'}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
              interface-cli Path Override (Optional)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={cliOverride}
                onChange={(e) => setCliOverride(e.target.value)}
                placeholder="Auto-detect workspace / bundled / global"
                className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
              />
              <button
                type="button"
                onClick={async () => {
                  const picked = await window.browcall.pickFile();
                  if (picked) setCliOverride(picked);
                }}
                className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                title="Browse"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
              Node Binary Override (Optional)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={nodeOverride}
                onChange={(e) => setNodeOverride(e.target.value)}
                placeholder="Auto-detect node"
                className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
              />
              <button
                type="button"
                onClick={async () => {
                  const picked = await window.browcall.pickFile();
                  if (picked) setNodeOverride(picked);
                }}
                className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                title="Browse"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        <div className="pt-2 border-t border-slate-800/80 space-y-2">
          <div className="text-xs font-mono uppercase text-slate-400">
            Desktop App Background &amp; Tray Behavior
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={minimizeToTray}
              onChange={(e) => setMinimizeToTray(e.target.checked)}
              className="rounded border-slate-700 bg-slate-950 text-cyan-500"
            />
            Keep running in System Tray when closing window
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={launchAtLogin}
              onChange={(e) => setLaunchAtLogin(e.target.checked)}
              className="rounded border-slate-700 bg-slate-950 text-cyan-500"
            />
            Launch Browcall Desktop automatically at login
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={startMinimized}
              onChange={(e) => setStartMinimized(e.target.checked)}
              className="rounded border-slate-700 bg-slate-950 text-cyan-500"
            />
            Start Desktop App minimized to Tray
          </label>
        </div>

        {statusMsg && (
          <div className="text-xs font-mono text-cyan-300 bg-cyan-950/40 border border-cyan-800/50 rounded-lg px-3 py-2 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {statusMsg}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono text-xs font-bold uppercase disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save & Sync Units'}
          </button>
        </div>
      </form>

      {/* OS Auto-Start Diagnostics */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                OS Boot Auto-Start ({autostart.platform} • {autostart.mechanism})
              </h3>
              <p className="text-xs text-slate-400">
                Background services run via <code className="font-mono">interface-cli</code> on
                boot/login even when the GUI window is closed.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {autostart.platform === 'linux' && autostart.systemdAvailable && !autostart.lingerEnabled && (
              <button
                type="button"
                onClick={handleEnableLinger}
                className="px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-xs font-mono text-amber-300 hover:bg-amber-500/25"
              >
                Enable systemd Linger
              </button>
            )}
            <button
              type="button"
              onClick={() => void onSyncAutoStart()}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200 inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Re-sync OS Units
            </button>
          </div>
        </div>

        <div className="space-y-2">
          {autostart.units.map((unit) => (
            <div
              key={unit.id}
              className="bg-slate-950 border border-slate-800/80 rounded-lg px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-mono"
            >
              <div className="min-w-0">
                <div className="text-slate-200 font-semibold">{unit.label}</div>
                <div className="text-[11px] text-slate-500 truncate">{unit.unitPath}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] uppercase ${
                    unit.installed
                      ? 'bg-cyan-950/60 border-cyan-800/60 text-cyan-300'
                      : 'bg-slate-900 border-slate-800 text-slate-500'
                  }`}
                >
                  {unit.installed ? 'Installed' : 'Not Installed'}
                </span>
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] uppercase ${
                    unit.active
                      ? 'bg-emerald-950/60 border-emerald-800/60 text-emerald-300'
                      : 'bg-slate-900 border-slate-800 text-slate-500'
                  }`}
                >
                  {unit.active ? `Active${unit.pid ? ` (${unit.pid})` : ''}` : 'Inactive'}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
