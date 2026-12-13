import React, { useState } from 'react';
import {
  FileCode,
  FolderOpen,
  Link2,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Square,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { BridgeProfile, DesktopSnapshot } from 'interfaces';
import { OwnerBadge, StatusBadge } from './StatusBadge';

interface BridgesViewProps {
  snapshot: DesktopSnapshot;
  busyIds: Set<string>;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onRestart: (id: string) => void;
  onUpsertBridge: (
    bridge: BridgeProfile,
    options?: { generateConfig?: boolean }
  ) => Promise<void>;
  onRemoveBridge: (bridgeId: string) => Promise<void>;
  onOpenLogs: (sourceId: string) => void;
}

function toWorkspaceSlug(dirPath: string): string {
  const parts = dirPath.replace(/[/\\]+$/, '').split(/[/\\]/);
  const folder = parts[parts.length - 1] || 'local_bridge';
  return (
    folder
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '') || 'local_bridge'
  );
}

export const BridgesView: React.FC<BridgesViewProps> = ({
  snapshot,
  busyIds,
  onStart,
  onStop,
  onRestart,
  onUpsertBridge,
  onRemoveBridge,
  onOpenLogs,
}) => {
  const { config, services, gatewayBridges } = snapshot;
  const defaultGatewayUrl = `ws://localhost:${config.gateway.wsPort}`;

  const [showAddModal, setShowAddModal] = useState(false);
  const [projectDir, setProjectDir] = useState('');
  const [workspaceId, setWorkspaceId] = useState('');
  const [bridgeId, setBridgeId] = useState('');
  const [clientName, setClientName] = useState('');
  const [configPath, setConfigPath] = useState('');
  const [gatewayUrl, setGatewayUrl] = useState(defaultGatewayUrl);
  const [autoStart, setAutoStart] = useState(true);
  const [generateFromTemplate, setGenerateFromTemplate] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  const [editingBridge, setEditingBridge] = useState<BridgeProfile | null>(null);
  const [configEditorText, setConfigEditorText] = useState('');
  const [configEditorError, setConfigEditorError] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);

  const openAddModal = () => {
    setProjectDir('');
    setWorkspaceId('');
    setBridgeId('');
    setClientName('');
    setConfigPath('');
    setGatewayUrl(defaultGatewayUrl);
    setAutoStart(true);
    setGenerateFromTemplate(true);
    setFormError(null);
    setShowAddModal(true);
  };

  const handleBrowseDir = async () => {
    const picked = await window.browcall.pickDirectory();
    if (!picked) return;
    setProjectDir(picked);
    const slug = toWorkspaceSlug(picked);
    if (!workspaceId) setWorkspaceId(slug);
    if (!bridgeId) setBridgeId(slug);
    if (!clientName) setClientName(`${slug} Bridge`);
    if (!configPath) setConfigPath(`${picked}/mcp-config.json`);
  };

  const handleSubmitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectDir.trim()) {
      setFormError('Project directory is required');
      return;
    }
    const slug = workspaceId.trim() || toWorkspaceSlug(projectDir);
    const uniqueId =
      config.bridges.some((b) => b.id === slug) ? `${slug}_${Date.now().toString(36)}` : slug;

    const newBridge: BridgeProfile = {
      id: uniqueId,
      name: clientName.trim() || `${slug} Bridge`,
      projectDir: projectDir.trim(),
      configPath: configPath.trim() || `${projectDir.trim()}/mcp-config.json`,
      workspaceId: slug,
      bridgeId: bridgeId.trim() || slug,
      clientName: clientName.trim() || `${slug} Bridge`,
      gatewayUrl: gatewayUrl.trim() || defaultGatewayUrl,
      enabled: true,
      autoStart,
    };

    try {
      await onUpsertBridge(newBridge, { generateConfig: generateFromTemplate });
      setShowAddModal(false);
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err || 'Failed to add bridge');
      const cleanedMsg = rawMsg.replace(
        /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,
        ''
      );
      setFormError(cleanedMsg || 'Failed to add bridge');
    }
  };

  const openConfigEditor = async (bridge: BridgeProfile) => {
    setEditingBridge(bridge);
    setConfigEditorError(null);
    const result = await window.browcall.readBridgeMcpConfig(bridge.configPath);
    if (result.exists) {
      setConfigEditorText(result.content);
    } else {
      setConfigEditorText(
        JSON.stringify(
          {
            gatewayUrl: bridge.gatewayUrl,
            workspaceId: bridge.workspaceId,
            bridgeId: bridge.bridgeId,
            clientName: bridge.clientName,
            mcpServers: {
              filesystem: {
                command: 'npm',
                args: ['exec', '--yes', '@modelcontextprotocol/server-filesystem', bridge.projectDir],
              },
            },
          },
          null,
          2
        )
      );
    }
  };

  const handleRegenerateFromCli = async () => {
    if (!editingBridge) return;
    setConfigEditorError(null);
    try {
      const res = await window.browcall.generateBridgeConfig(editingBridge);
      setConfigEditorText(res.content);
    } catch (err: any) {
      setConfigEditorError(err?.message || 'Failed to generate config via interface-cli');
    }
  };

  const handleSaveConfigEditor = async () => {
    if (!editingBridge) return;
    setSavingConfig(true);
    setConfigEditorError(null);
    try {
      JSON.parse(configEditorText);
      await window.browcall.writeBridgeMcpConfig(editingBridge.configPath, configEditorText);
      setEditingBridge(null);
    } catch (err: any) {
      setConfigEditorError(err?.message || 'Invalid JSON configuration');
    } finally {
      setSavingConfig(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">
            Local MCP Bridges ({config.bridges.length})
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Each bridge runs <code className="text-cyan-300 font-mono">local-mcp-bridge</code> via{' '}
            <code className="text-cyan-300 font-mono">interface-cli</code> and connects outbound to{' '}
            <code className="text-indigo-300 font-mono">{defaultGatewayUrl}</code>
          </p>
        </div>

        <button
          type="button"
          onClick={openAddModal}
          className="px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          Add Bridge
        </button>
      </div>

      {config.bridges.length === 0 ? (
        <div className="bg-slate-900/60 border border-dashed border-slate-700 rounded-xl p-10 text-center">
          <Wrench className="w-8 h-8 text-slate-500 mx-auto mb-3" />
          <div className="text-sm font-medium text-slate-200">
            No Local MCP Bridges configured yet
          </div>
          <p className="text-xs text-slate-400 max-w-md mx-auto mt-1">
            Add a workspace folder to spawn a dedicated <code className="font-mono">local-mcp-bridge</code>{' '}
            with its own <code className="font-mono">mcp-config.json</code> and optional boot auto-start.
          </p>
          <button
            type="button"
            onClick={openAddModal}
            className="mt-4 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono text-xs font-bold uppercase"
          >
            Add First Bridge
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {config.bridges.map((bridge) => {
            const serviceId = `bridge:${bridge.id}`;
            const state = services.find((s) => s.id === serviceId);
            const liveGwBridge = gatewayBridges?.bridges?.find(
              (gb) => gb.workspaceId === bridge.workspaceId || gb.bridgeId === bridge.bridgeId
            );
            const isBusy = busyIds.has(serviceId);

            return (
              <div
                key={bridge.id}
                className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-100">
                        {bridge.clientName}
                      </span>
                      {state && <StatusBadge status={state.status} />}
                      {state && <OwnerBadge owner={state.owner} />}
                      {liveGwBridge ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-700/50 text-[10px] font-mono text-emerald-300">
                          <Link2 className="w-3 h-3" />
                          Registered ({liveGwBridge.tools.length} tools)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] font-mono text-slate-500">
                          Not registered on Gateway
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono text-slate-400">
                      <span>
                        workspace: <strong className="text-cyan-300">{bridge.workspaceId}</strong>
                      </span>
                      <span>
                        bridgeId: <strong className="text-slate-200">{bridge.bridgeId}</strong>
                      </span>
                      <span>
                        gateway: <strong className="text-indigo-300">{bridge.gatewayUrl}</strong>
                      </span>
                      {state?.pid && (
                        <span>
                          PID: <strong className="text-slate-200">{state.pid}</strong>
                        </span>
                      )}
                    </div>

                    <div className="text-[11px] font-mono text-slate-500 truncate">
                      Dir: {bridge.projectDir} • Config: {bridge.configPath}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openConfigEditor(bridge)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs font-mono text-slate-300 inline-flex items-center gap-1.5"
                    >
                      <FileCode className="w-3.5 h-3.5" />
                      mcp-config.json
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenLogs(serviceId)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs font-mono text-slate-300 inline-flex items-center gap-1.5"
                    >
                      <Terminal className="w-3.5 h-3.5" />
                      Logs
                    </button>

                    {state?.status === 'running' ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onRestart(serviceId)}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                          Restart
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onStop(serviceId)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-xs font-mono text-rose-300 inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <Square className="w-3.5 h-3.5" />
                          Stop
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onStart(serviceId)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-mono font-bold text-slate-950 inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Start
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void onRemoveBridge(bridge.id)}
                      className="p-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-rose-700/60 text-slate-400 hover:text-rose-400"
                      title="Remove bridge"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {state?.lastError && (
                  <div className="text-xs font-mono text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-lg px-3 py-2">
                    {state.lastError}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/70">
                  <div className="flex items-center gap-4">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={bridge.enabled}
                        onChange={(e) =>
                          void onUpsertBridge({ ...bridge, enabled: e.target.checked })
                        }
                        className="rounded border-slate-700 bg-slate-950 text-cyan-500"
                      />
                      Included in Start All
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={bridge.autoStart}
                        onChange={(e) =>
                          void onUpsertBridge({ ...bridge, autoStart: e.target.checked })
                        }
                        className="rounded border-slate-700 bg-slate-950 text-cyan-500"
                      />
                      Auto-start on boot
                    </label>
                  </div>

                  {liveGwBridge && liveGwBridge.tools.length > 0 && (
                    <div className="text-[11px] font-mono text-slate-400 truncate max-w-md">
                      Tools: {liveGwBridge.tools.map((t) => t.name).join(', ')}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add Bridge Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl w-full max-w-lg p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">Add Local MCP Bridge</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="text-xs font-mono text-slate-400 hover:text-slate-200"
              >
                ESC
              </button>
            </div>

            <form onSubmit={handleSubmitAdd} className="space-y-3">
              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  Project Directory
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={projectDir}
                    onChange={(e) => {
                      const val = e.target.value;
                      setProjectDir(val);
                      if (val.trim()) {
                        const slug = toWorkspaceSlug(val);
                        setWorkspaceId(slug);
                        setBridgeId(slug);
                        setClientName(`${slug} Bridge`);
                        setConfigPath(`${val.replace(/[/\\]+$/, '')}/mcp-config.json`);
                      }
                    }}
                    placeholder="/path/to/workspace"
                    className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={handleBrowseDir}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200 inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Browse
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    Workspace ID
                  </label>
                  <input
                    type="text"
                    value={workspaceId}
                    onChange={(e) => setWorkspaceId(e.target.value)}
                    placeholder="my_project"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    Bridge ID
                  </label>
                  <input
                    type="text"
                    value={bridgeId}
                    onChange={(e) => setBridgeId(e.target.value)}
                    placeholder="my_project"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    Client Name
                  </label>
                  <input
                    type="text"
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    placeholder="My Project Bridge"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    Gateway WebSocket URL
                  </label>
                  <input
                    type="text"
                    value={gatewayUrl}
                    onChange={(e) => setGatewayUrl(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  Config File Path (mcp-config.json)
                </label>
                <input
                  type="text"
                  value={configPath}
                  onChange={(e) => setConfigPath(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
                />
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={generateFromTemplate}
                    onChange={(e) => setGenerateFromTemplate(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-950 text-cyan-500"
                  />
                  Generate <code className="font-mono text-cyan-300">mcp-config.json</code> using{' '}
                  <code className="font-mono text-cyan-300">interface-cli</code> template
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoStart}
                    onChange={(e) => setAutoStart(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-950 text-cyan-500"
                  />
                  Auto-start this bridge on system boot
                </label>
              </div>

              {formError && (
                <div className="text-xs font-mono text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-lg px-3 py-2">
                  {formError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-xs font-mono font-bold text-slate-950"
                >
                  Create Bridge
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Config Editor Modal */}
      {editingBridge && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl w-full max-w-2xl p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-100">
                  Edit Bridge Config — {editingBridge.clientName}
                </h3>
                <p className="text-xs font-mono text-slate-400">{editingBridge.configPath}</p>
              </div>
              <button
                type="button"
                onClick={handleRegenerateFromCli}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-cyan-300 inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Regenerate via CLI
              </button>
            </div>

            <textarea
              value={configEditorText}
              onChange={(e) => setConfigEditorText(e.target.value)}
              rows={16}
              spellCheck={false}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
            />

            {configEditorError && (
              <div className="text-xs font-mono text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-lg px-3 py-2">
                {configEditorError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingBridge(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200"
              >
                Close
              </button>
              <button
                type="button"
                disabled={savingConfig}
                onClick={handleSaveConfigEditor}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-mono font-bold text-slate-950 disabled:opacity-50"
              >
                {savingConfig ? 'Saving...' : 'Save mcp-config.json'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
