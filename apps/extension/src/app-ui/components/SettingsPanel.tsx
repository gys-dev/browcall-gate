import React, { useEffect, useState } from "react";
import { ConnectWindowEnum } from "interfaces";
import { Host, SessionPayload } from "../../common/interface";
import {
    ContextRotationConfig,
    ContextSwitchMode,
    DEFAULT_CONTEXT_ROTATION_CONFIG,
    getContextRotationConfig,
    getTabHistoryScopeOverride,
    HistoryScopeMode,
    resetContextRotationConfig,
    saveContextRotationConfig,
    setTabHistoryScopeOverride,
    subscribeContextRotationConfig,
} from "../../common/context-rotation";

interface SettingsPanelProps {
    activeHost?: Host;
    tabId?: number;
    session: SessionPayload | null;
    onBack: () => void;
    onWorkspaceUpdated?: (workspaceId?: string) => void;
}

const HOST_OPTIONS: Array<{ value: Host; label: string }> = [
    { value: Host.ChatGPT, label: "ChatGPT" },
    { value: Host.Claude, label: "Claude" },
    { value: Host.Gemini, label: "Gemini" },
    { value: Host.PerplexityAI, label: "Perplexity" },
];

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
    activeHost,
    tabId,
    session,
    onBack,
    onWorkspaceUpdated,
}) => {
    const [selectedHost, setSelectedHost] = useState<Host>(activeHost || Host.ChatGPT);
    const [config, setConfig] = useState<ContextRotationConfig>({
        ...DEFAULT_CONTEXT_ROTATION_CONFIG,
    });
    const [tabScopeOverride, setTabScopeOverrideState] = useState<HistoryScopeMode | "default">(
        "default"
    );
    const [workspaceDraft, setWorkspaceDraft] = useState(session?.workspaceId || "");
    const [promptDraft, setPromptDraft] = useState("");
    const [turnDraft, setTurnDraft] = useState("3");
    const [statusMsg, setStatusMsg] = useState<string | null>(null);
    const [busyBind, setBusyBind] = useState(false);

    useEffect(() => {
        if (activeHost) {
            setSelectedHost(activeHost);
        }
    }, [activeHost]);

    useEffect(() => {
        setWorkspaceDraft(session?.workspaceId || "");
    }, [session?.workspaceId]);

    useEffect(() => {
        void getContextRotationConfig(selectedHost).then((cfg) => {
            setConfig(cfg);
            setPromptDraft(cfg.customInitialPrompt || "");
            setTurnDraft(String(cfg.summaryIntervalTurns));
        });
        return subscribeContextRotationConfig((cfg) => {
            setConfig(cfg);
            setPromptDraft(cfg.customInitialPrompt || "");
            setTurnDraft(String(cfg.summaryIntervalTurns));
        }, selectedHost);
    }, [selectedHost]);

    useEffect(() => {
        if (typeof tabId !== "number") {
            setTabScopeOverrideState("default");
            return;
        }
        void getTabHistoryScopeOverride(tabId).then((override) => {
            setTabScopeOverrideState(override ?? "default");
        });
    }, [tabId]);

    const updateConfig = async (patch: Partial<ContextRotationConfig>) => {
        const next = await saveContextRotationConfig(patch, selectedHost);
        setConfig(next);
    };

    const commitTurnInterval = async (rawValue: string) => {
        const parsed = parseInt(rawValue, 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
            setTurnDraft(String(config.summaryIntervalTurns));
            return;
        }
        await updateConfig({ summaryIntervalTurns: parsed });
        setStatusMsg(`Auto-summary interval set to every ${Math.min(100, Math.max(1, parsed))} turn(s).`);
    };

    const handleTabScopeChange = async (nextScope: HistoryScopeMode | "default") => {
        if (typeof tabId !== "number") return;
        await setTabHistoryScopeOverride(tabId, nextScope);
        setTabScopeOverrideState(nextScope);
        setStatusMsg(
            nextScope === "default"
                ? `Tab #${tabId} now uses default scope (${config.defaultHistoryScope}).`
                : `Tab #${tabId} history scope locked to "${nextScope}".`
        );
    };

    const handleBindWorkspace = async () => {
        const normalized = workspaceDraft.trim();
        if (typeof tabId !== "number") return;
        setBusyBind(true);
        setStatusMsg(null);
        try {
            if (session?.apiPort) {
                const res = await fetch(`http://localhost:${session.apiPort}/v1/browser/bind`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ tabId, workspaceId: normalized }),
                });
                if (!res.ok) {
                    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
                    throw new Error(errBody.error || `Bind failed (${res.status})`);
                }
            }
            await chrome.runtime.sendMessage({
                source: ConnectWindowEnum.UpdateSessionWorkspace,
                payload: { tabId, workspaceId: normalized || undefined },
            });
            onWorkspaceUpdated?.(normalized || undefined);
            setStatusMsg(
                normalized
                    ? `Assigned workspace "${normalized}" to Tab #${tabId}.`
                    : `Cleared workspace binding for Tab #${tabId}.`
            );
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : "Failed to bind workspace");
        } finally {
            setBusyBind(false);
        }
    };

    const handleAutoDetectWorkspace = async () => {
        if (typeof tabId !== "number" || !session?.apiPort) {
            setStatusMsg("Pin this tab to an active API port to auto-detect workspace.");
            return;
        }
        setBusyBind(true);
        setStatusMsg(null);
        try {
            const res = await fetch(`http://localhost:${session.apiPort}/v1/browser/tabs`);
            if (!res.ok) throw new Error(`Failed to query tabs (${res.status})`);
            const data = (await res.json()) as {
                tabs?: Array<{ tabId?: number; workspaceId?: string }>;
            };
            const match = (data.tabs || []).find((t) => t.tabId === tabId);
            const detected = match?.workspaceId?.trim();
            if (!detected) {
                setStatusMsg("No workspace assigned yet — send a Claude Code prompt to auto-bind.");
                return;
            }
            setWorkspaceDraft(detected);
            await chrome.runtime.sendMessage({
                source: ConnectWindowEnum.UpdateSessionWorkspace,
                payload: { tabId, workspaceId: detected },
            });
            onWorkspaceUpdated?.(detected);
            setStatusMsg(`Detected workspace "${detected}" for Tab #${tabId}.`);
        } catch (err) {
            setStatusMsg(err instanceof Error ? err.message : "Auto-detect failed");
        } finally {
            setBusyBind(false);
        }
    };

    return (
        <div className="flex flex-col h-[380px] max-h-[380px] overflow-hidden min-w-0 w-full">
            <div className="shrink-0 flex items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-800/80">
                <div className="flex items-center gap-2 min-w-0">
                    <button
                        type="button"
                        onClick={onBack}
                        className="px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 font-mono text-[10px] cursor-pointer"
                    >
                        ← Back
                    </button>
                    <span className="text-[11px] font-mono uppercase tracking-wider text-slate-200 font-semibold truncate">
                        Settings
                    </span>
                </div>
                <button
                    type="button"
                    onClick={() => chrome.runtime.openOptionsPage()}
                    className="px-2 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 font-mono text-[9px] cursor-pointer"
                >
                    Selectors &amp; Full Options
                </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2.5 pr-0.5 text-[11px]">
                {/* Provider selector */}
                <div className="flex items-center gap-1 bg-slate-900/90 border border-slate-800 rounded-lg p-1">
                    {HOST_OPTIONS.map((opt) => (
                        <button
                            key={opt.value}
                            type="button"
                            onClick={() => setSelectedHost(opt.value)}
                            className={`flex-1 py-1 rounded font-mono text-[10px] cursor-pointer transition-colors ${
                                selectedHost === opt.value
                                    ? "bg-cyan-500/20 text-cyan-300 font-semibold border border-cyan-500/30"
                                    : "text-slate-400 hover:text-slate-200"
                            }`}
                        >
                            {opt.label}
                        </button>
                    ))}
                </div>

                {/* Auto-Summary & Plan Preservation */}
                <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-2.5 flex flex-col gap-2">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-cyan-300 font-semibold">
                        Plan &amp; Auto-Summary
                    </div>

                    <div className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5">
                        <div className="min-w-0">
                            <div className="text-slate-200 font-medium">Summarize Every N Turns</div>
                            <div className="text-[10px] text-slate-400">
                                Default: 3 turns (updates Project Info / Current Task)
                            </div>
                        </div>
                        <input
                            type="number"
                            min={1}
                            max={100}
                            value={turnDraft}
                            onChange={(e) => setTurnDraft(e.target.value)}
                            onBlur={(e) => void commitTurnInterval(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    void commitTurnInterval((e.target as HTMLInputElement).value);
                                }
                            }}
                            className="w-16 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-right font-mono text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                        />
                    </div>

                    <label className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5 cursor-pointer">
                        <div className="min-w-0">
                            <div className="text-slate-200 font-medium">Keep Full Plan (No Truncate / Skip)</div>
                            <div className="text-[10px] text-slate-400">
                                Preserve entire plans, steps, and recent turns without cutting
                            </div>
                        </div>
                        <input
                            type="checkbox"
                            checked={config.noTruncateHistory}
                            onChange={(e) => void updateConfig({ noTruncateHistory: e.target.checked })}
                            className="cursor-pointer"
                        />
                    </label>

                    {!config.noTruncateHistory && (
                        <div className="grid grid-cols-2 gap-1.5 bg-slate-950/70 border border-slate-800/60 rounded p-2">
                            <label className="flex flex-col gap-0.5">
                                <span className="text-[9px] font-mono text-slate-400">Project Info Max</span>
                                <input
                                    type="number"
                                    min={400}
                                    max={3500}
                                    value={config.projectInfoMaxChars}
                                    onChange={(e) =>
                                        void updateConfig({ projectInfoMaxChars: Number(e.target.value) })
                                    }
                                    className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 font-mono text-[10px] text-slate-100"
                                />
                            </label>
                            <label className="flex flex-col gap-0.5">
                                <span className="text-[9px] font-mono text-slate-400">Current Task Max</span>
                                <input
                                    type="number"
                                    min={400}
                                    max={4500}
                                    value={config.currentTaskMaxChars}
                                    onChange={(e) =>
                                        void updateConfig({ currentTaskMaxChars: Number(e.target.value) })
                                    }
                                    className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 font-mono text-[10px] text-slate-100"
                                />
                            </label>
                            <label className="flex flex-col gap-0.5">
                                <span className="text-[9px] font-mono text-slate-400">Reload History Max</span>
                                <input
                                    type="number"
                                    min={1000}
                                    max={7000}
                                    value={config.maxReloadHistoryChars}
                                    onChange={(e) =>
                                        void updateConfig({ maxReloadHistoryChars: Number(e.target.value) })
                                    }
                                    className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 font-mono text-[10px] text-slate-100"
                                />
                            </label>
                            <label className="flex flex-col gap-0.5">
                                <span className="text-[9px] font-mono text-slate-400">Reload System Max</span>
                                <input
                                    type="number"
                                    min={0}
                                    max={3000}
                                    value={config.maxReloadSystemChars}
                                    onChange={(e) =>
                                        void updateConfig({ maxReloadSystemChars: Number(e.target.value) })
                                    }
                                    className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 font-mono text-[10px] text-slate-100"
                                />
                            </label>
                        </div>
                    )}

                    <label className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5 cursor-pointer">
                        <span className="text-slate-200">Enable Auto-Summary &amp; Tab Rotation</span>
                        <input
                            type="checkbox"
                            checked={config.enabled}
                            onChange={(e) => void updateConfig({ enabled: e.target.checked })}
                            className="cursor-pointer"
                        />
                    </label>
                </div>

                {/* History Scope & Workspace */}
                <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-2.5 flex flex-col gap-2">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-300 font-semibold">
                        Workspace &amp; Tab History Scope
                    </div>

                    <label className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5">
                        <span className="text-slate-200">Default History Mode</span>
                        <select
                            value={config.defaultHistoryScope}
                            onChange={(e) =>
                                void updateConfig({
                                    defaultHistoryScope: e.target.value as HistoryScopeMode,
                                })
                            }
                            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-[10px] text-slate-100"
                        >
                            <option value="workspace">Workspace (Auto)</option>
                            <option value="tab">Individual Tab ID</option>
                        </select>
                    </label>

                    {typeof tabId === "number" && (
                        <label className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5">
                            <span className="text-slate-200">Tab #{tabId} Override</span>
                            <select
                                value={tabScopeOverride}
                                onChange={(e) =>
                                    void handleTabScopeChange(
                                        e.target.value as HistoryScopeMode | "default"
                                    )
                                }
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-[10px] text-slate-100"
                            >
                                <option value="default">Use Default ({config.defaultHistoryScope})</option>
                                <option value="workspace">Workspace Based</option>
                                <option value="tab">Tab #{tabId} Only</option>
                            </select>
                        </label>
                    )}

                    {typeof tabId === "number" && (
                        <div className="bg-slate-950 border border-slate-800/80 rounded px-2.5 py-2 flex flex-col gap-1.5">
                            <div className="flex items-center justify-between">
                                <span className="text-[10px] font-mono text-slate-400">
                                    Tab #{tabId} Workspace
                                </span>
                                <button
                                    type="button"
                                    disabled={busyBind}
                                    onClick={() => void handleAutoDetectWorkspace()}
                                    className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 cursor-pointer disabled:opacity-50"
                                >
                                    Auto-Detect
                                </button>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <input
                                    type="text"
                                    value={workspaceDraft}
                                    onChange={(e) => setWorkspaceDraft(e.target.value)}
                                    placeholder="e.g. gpt_inner_call"
                                    className="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-[10px] text-slate-100 focus:outline-none focus:border-cyan-500"
                                />
                                <button
                                    type="button"
                                    disabled={busyBind}
                                    onClick={() => void handleBindWorkspace()}
                                    className="shrink-0 px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] cursor-pointer disabled:opacity-50"
                                >
                                    Assign
                                </button>
                            </div>
                        </div>
                    )}

                    <label className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5 cursor-pointer">
                        <span className="text-slate-200">Clear History on User Disconnect</span>
                        <input
                            type="checkbox"
                            checked={config.clearHistoryOnDisconnect}
                            onChange={(e) =>
                                void updateConfig({ clearHistoryOnDisconnect: e.target.checked })
                            }
                            className="cursor-pointer"
                        />
                    </label>
                </div>

                {/* Suggested Context Switch & Reliability Settings */}
                <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-2.5 flex flex-col gap-2">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-slate-300 font-semibold">
                        Context Rotation &amp; Reliability
                    </div>

                    <label className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5">
                        <span className="text-slate-200">Switch Mode</span>
                        <select
                            value={config.switchMode}
                            onChange={(e) =>
                                void updateConfig({ switchMode: e.target.value as ContextSwitchMode })
                            }
                            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-[10px] text-slate-100"
                        >
                            <option value="in_tab_new_chat">Stay in Current Tab</option>
                            <option value="new_chrome_tab">Open New Chrome Tab</option>
                        </select>
                    </label>

                    {config.switchMode === "new_chrome_tab" && (
                        <label className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5 cursor-pointer">
                            <span className="text-slate-200">Close Old Tab After Switch</span>
                            <input
                                type="checkbox"
                                checked={config.closeOldTabOnSwitch}
                                onChange={(e) =>
                                    void updateConfig({ closeOldTabOnSwitch: e.target.checked })
                                }
                                className="cursor-pointer"
                            />
                        </label>
                    )}

                    <label className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5 cursor-pointer">
                        <span className="text-slate-200">Auto-Switch on Limit Popup</span>
                        <input
                            type="checkbox"
                            checked={config.forceSwitchOnPopup}
                            onChange={(e) =>
                                void updateConfig({ forceSwitchOnPopup: e.target.checked })
                            }
                            className="cursor-pointer"
                        />
                    </label>

                    <div className="grid grid-cols-2 gap-1.5">
                        <label className="flex flex-col gap-0.5 bg-slate-950 border border-slate-800/80 rounded px-2 py-1.5">
                            <span className="text-[9px] font-mono text-slate-400">Reach Timeout (ms)</span>
                            <input
                                type="number"
                                min={3000}
                                max={90000}
                                step={1000}
                                value={config.reachTimeoutMs}
                                onChange={(e) =>
                                    void updateConfig({ reachTimeoutMs: Number(e.target.value) })
                                }
                                className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 font-mono text-[10px] text-slate-100"
                            />
                        </label>
                        <label className="flex flex-col gap-0.5 bg-slate-950 border border-slate-800/80 rounded px-2 py-1.5">
                            <span className="text-[9px] font-mono text-slate-400">Summary Timeout (ms)</span>
                            <input
                                type="number"
                                min={5000}
                                max={180000}
                                step={1000}
                                value={config.summaryTimeoutMs}
                                onChange={(e) =>
                                    void updateConfig({ summaryTimeoutMs: Number(e.target.value) })
                                }
                                className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 font-mono text-[10px] text-slate-100"
                            />
                        </label>
                    </div>

                    <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800/80 rounded px-2.5 py-1.5">
                        <span className="text-[9px] font-mono uppercase text-slate-400">
                            Custom Initial Context Prompt
                        </span>
                        <textarea
                            rows={2}
                            value={promptDraft}
                            onChange={(e) => setPromptDraft(e.target.value)}
                            onBlur={(e) => void updateConfig({ customInitialPrompt: e.target.value })}
                            placeholder="Optional instructions prepended on first turn..."
                            className="bg-slate-900 border border-slate-700 rounded px-2 py-1 font-mono text-[10px] text-slate-100 focus:outline-none focus:border-cyan-500"
                        />
                    </label>
                </div>

                {statusMsg && (
                    <div className="text-[10px] font-mono text-cyan-300 bg-cyan-950/40 border border-cyan-800/50 rounded px-2.5 py-1.5">
                        {statusMsg}
                    </div>
                )}

                <button
                    type="button"
                    onClick={async () => {
                        const reset = await resetContextRotationConfig(selectedHost);
                        setConfig(reset);
                        setPromptDraft(reset.customInitialPrompt || "");
                        setTurnDraft(String(reset.summaryIntervalTurns));
                        setStatusMsg(`Reset ${selectedHost} settings to defaults.`);
                    }}
                    className="w-full py-1.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 font-mono text-[10px] text-slate-300 cursor-pointer"
                >
                    Reset Provider Defaults
                </button>
            </div>
        </div>
    );
};
