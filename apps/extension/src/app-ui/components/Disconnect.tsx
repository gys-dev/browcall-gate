import React, { useEffect, useState } from "react";
import { ConnectWindowEnum } from "interfaces";
import { Host, SessionPayload } from "../../common/interface";

interface DisconnectProps {
    onDisconnect: () => void;
    session: SessionPayload;
    host?: Host;
}

interface ContextStatusInfo {
    supported?: boolean;
    enabled?: boolean;
    switchMode?: string;
    summaryIntervalTurns?: number;
    turnsSinceLastSummary?: number;
    nextSummarySlot?: 'project_info' | 'current_task';
    historyCount?: number;
    rotationCount?: number;
}

export const Disconnect: React.FC<DisconnectProps> = ({
    onDisconnect,
    session,
    host,
}) => {
    const [contextStatus, setContextStatus] = useState<ContextStatusInfo | null>(null);
    const [busyAction, setBusyAction] = useState<"summary" | "rotate" | null>(null);
    const [actionMsg, setActionMsg] = useState<string | null>(null);

    const refreshStatus = async () => {
        try {
            const res = await chrome.runtime.sendMessage({
                source: ConnectWindowEnum.ContextStatus,
                payload: { tabId: session.tabId },
            });
            if (res?.ok) setContextStatus(res);
        } catch {
            // ignore
        }
    };

    useEffect(() => {
        if (host !== Host.ChatGPT) return;
        void refreshStatus();
    }, [host, session.tabId]);

    const handleManualSummary = async () => {
        setBusyAction("summary");
        setActionMsg(null);
        try {
            const res = await chrome.runtime.sendMessage({
                source: ConnectWindowEnum.TriggerManualSummary,
                payload: { tabId: session.tabId },
            });
            if (res?.ok) {
                setActionMsg(
                    res.slot === "project_info"
                        ? "Saved Project Info."
                        : "Updated Current Task."
                );
                await refreshStatus();
            } else {
                setActionMsg(res?.error || "Failed to summarize");
            }
        } catch (err) {
            setActionMsg(err instanceof Error ? err.message : "Summary request failed");
        } finally {
            setBusyAction(null);
        }
    };

    const handleManualRotate = async () => {
        setBusyAction("rotate");
        setActionMsg(null);
        try {
            const res = await chrome.runtime.sendMessage({
                source: ConnectWindowEnum.TriggerContextRotate,
                payload: { tabId: session.tabId },
            });
            if (res?.ok) {
                setActionMsg("Switched & reapplied history.");
                await refreshStatus();
            } else {
                setActionMsg(res?.error || "Failed to switch tab");
            }
        } catch (err) {
            setActionMsg(err instanceof Error ? err.message : "Switch request failed");
        } finally {
            setBusyAction(null);
        }
    };

    return (
        <div className="bg-slate-900/90 rounded-lg border border-slate-800 p-3 my-2 shadow-inner">
            <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-1.5">
                    <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                    </span>
                    <span className="text-[10px] uppercase font-mono tracking-wider text-slate-300 font-semibold">
                        Live Session
                    </span>
                </div>
                <div className="flex items-center gap-1.5 min-w-0">
                    <span
                        title={
                            session.workspaceId
                                ? session.projectDir
                                    ? `Workspace: ${session.workspaceId}\nPath: ${session.projectDir}`
                                    : `Sticky workspace: ${session.workspaceId}`
                                : "Waiting for workspace auto-assignment"
                        }
                        className={`text-[9px] font-mono px-1.5 py-0.5 rounded border truncate max-w-[140px] ${
                            session.workspaceId
                                ? "text-cyan-300 bg-cyan-950/60 border-cyan-700/50"
                                : "text-amber-300 bg-amber-950/50 border-amber-700/50"
                        }`}
                    >
                        {session.workspaceId ? `WS: ${session.workspaceId}` : "WS: AUTO"}
                    </span>
                    <span className="text-[9px] font-mono text-emerald-400 bg-emerald-950/60 border border-emerald-800/50 px-1.5 py-0.5 rounded">
                        ACTIVE
                    </span>
                </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
                <div className="flex flex-col bg-slate-950 border border-slate-800/80 rounded px-2 py-1.5">
                    <span className="text-[9px] font-mono text-slate-500 uppercase tracking-tight">Tab ID</span>
                    <span className="text-xs font-mono font-semibold text-slate-200 mt-0.5 truncate">
                        {session.tabId}
                    </span>
                </div>

                <div className="flex flex-col bg-slate-950 border border-slate-800/80 rounded px-2 py-1.5">
                    <span className="text-[9px] font-mono text-slate-500 uppercase tracking-tight">API Port</span>
                    <span className="text-xs font-mono font-semibold text-cyan-400 mt-0.5 truncate">
                        {session.apiPort}
                    </span>
                </div>

                <div className="flex flex-col bg-slate-950 border border-slate-800/80 rounded px-2 py-1.5">
                    <span className="text-[9px] font-mono text-slate-500 uppercase tracking-tight">Socket</span>
                    <span className="text-xs font-mono font-semibold text-cyan-400 mt-0.5 truncate">
                        {session.socketPort}
                    </span>
                </div>
            </div>

            {host === Host.ChatGPT && (
                <div className="mt-2.5 bg-slate-950/80 border border-slate-800/80 rounded p-2 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-[10px] font-mono">
                        <span className="text-slate-400">
                            Loop: {contextStatus?.turnsSinceLastSummary ?? 0}/{contextStatus?.summaryIntervalTurns ?? 3} · {contextStatus?.nextSummarySlot === "project_info" ? "Proj" : "Task"}
                        </span>
                        <span className="text-slate-300">
                            {contextStatus?.historyCount ?? 0} saved · {contextStatus?.rotationCount ?? 0}x sw
                        </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                        <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={handleManualSummary}
                            className="py-1 px-2 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] font-semibold uppercase tracking-wider cursor-pointer disabled:opacity-50"
                        >
                            {busyAction === "summary" ? "Saving..." : "Summarize"}
                        </button>
                        <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={handleManualRotate}
                            className="py-1 px-2 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 font-mono text-[10px] font-semibold uppercase tracking-wider cursor-pointer disabled:opacity-50"
                        >
                            {busyAction === "rotate" ? "Switching..." : "Switch Tab"}
                        </button>
                    </div>
                    {actionMsg && (
                        <div className="text-[10px] font-mono text-slate-300">
                            {actionMsg}
                        </div>
                    )}
                </div>
            )}

            <button
                type="button"
                onClick={onDisconnect}
                className="w-full mt-3 py-1.5 px-3 rounded bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 hover:text-rose-300 border border-rose-500/30 hover:border-rose-500/60 font-mono text-xs font-bold tracking-wider uppercase transition-all duration-150 active:scale-[0.98] cursor-pointer"
            >
                Disconnect
            </button>
        </div>
    );
};
