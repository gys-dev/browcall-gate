import React, { useEffect, useMemo, useState } from "react";
import { ConnectWindowEnum } from "interfaces";
import { Host } from "../../common/interface";
import {
    clearSummaryHistory,
    ContextRotationConfig,
    DEFAULT_CONTEXT_ROTATION_CONFIG,
    deleteSummaryHistoryEntry,
    formatSummaryHistoryForReload,
    getContextRotationConfig,
    getSummaryHistory,
    getTabHistoryScopeOverride,
    HistoryScopeMode,
    listKnownHistoryWorkspaces,
    setTabHistoryScopeOverride,
    splitSummarySlots,
    subscribeContextRotationConfig,
    subscribeSummaryHistory,
    SummaryHistoryEntry,
    updateSummaryHistoryEntry,
    upsertSummarySlot,
} from "../../common/context-rotation";

interface SummaryHistoryPanelProps {
    compact?: boolean;
    host?: Host;
    tabId?: number;
    workspaceId?: string;
    apiPort?: number;
}

type PrimarySlot = "project_info" | "current_task";

const SLOT_META: Record<
    PrimarySlot,
    { title: string; badge: string; emptyHint: string; badgeClass: string }
> = {
    project_info: {
        title: "Project Information",
        badge: "PROJECT INFO",
        emptyHint: "Auto-captured on initial batch (every 3 turns). Compact repo/architecture context.",
        badgeClass: "bg-indigo-950/70 border-indigo-700/60 text-indigo-300",
    },
    current_task: {
        title: "Current Task",
        badge: "CURRENT TASK",
        emptyHint: "Updated in-place on subsequent batches after Project Info is captured.",
        badgeClass: "bg-cyan-950/70 border-cyan-700/60 text-cyan-300",
    },
};

export const SummaryHistoryPanel: React.FC<SummaryHistoryPanelProps> = ({
    compact = false,
    host = Host.ChatGPT,
    tabId,
    workspaceId,
    apiPort,
}) => {
    const [entries, setEntries] = useState<SummaryHistoryEntry[]>([]);
    const [rotationConfig, setRotationConfig] = useState<ContextRotationConfig>({
        ...DEFAULT_CONTEXT_ROTATION_CONFIG,
    });
    const [detectedWorkspaceId, setDetectedWorkspaceId] = useState<string | undefined>(workspaceId);
    const [knownWorkspaces, setKnownWorkspaces] = useState<string[]>([]);
    const [tabScopeOverride, setTabScopeOverrideState] = useState<HistoryScopeMode | null>(null);
    const [editingTarget, setEditingTarget] = useState<string | null>(null);
    const [editDraft, setEditDraft] = useState("");

    useEffect(() => {
        setDetectedWorkspaceId(workspaceId);
    }, [workspaceId]);

    useEffect(() => {
        if (workspaceId || typeof tabId !== "number" || !apiPort) return;
        let cancelled = false;
        const detect = async () => {
            try {
                const res = await fetch(`http://localhost:${apiPort}/v1/browser/tabs`);
                if (!res.ok || cancelled) return;
                const data = (await res.json()) as {
                    tabs?: Array<{ tabId?: number; workspaceId?: string }>;
                };
                const match = (data.tabs || []).find((t) => t.tabId === tabId);
                const found = match?.workspaceId?.trim();
                if (found && !cancelled) {
                    setDetectedWorkspaceId(found);
                    void chrome.runtime
                        .sendMessage({
                            source: ConnectWindowEnum.UpdateSessionWorkspace,
                            payload: { tabId, workspaceId: found },
                        })
                        .catch(() => undefined);
                }
            } catch {
                // ignore offline API
            }
        };
        void detect();
        return () => {
            cancelled = true;
        };
    }, [workspaceId, tabId, apiPort]);

    useEffect(() => {
        void getContextRotationConfig(host).then((cfg) => setRotationConfig(cfg));
        return subscribeContextRotationConfig((cfg) => setRotationConfig(cfg), host);
    }, [host]);

    useEffect(() => {
        if (typeof tabId !== "number") {
            setTabScopeOverrideState(null);
            return;
        }
        void getTabHistoryScopeOverride(tabId).then((ov) => setTabScopeOverrideState(ov));
    }, [tabId]);

    useEffect(() => {
        void listKnownHistoryWorkspaces().then((list) => {
            const merged = new Set(list);
            if (detectedWorkspaceId) merged.add(detectedWorkspaceId);
            setKnownWorkspaces(Array.from(merged).sort());
        });
    }, [detectedWorkspaceId, entries.length]);

    const effectiveScope: HistoryScopeMode = useMemo(() => {
        const desired = tabScopeOverride ?? rotationConfig.defaultHistoryScope;
        if (desired === "workspace" && detectedWorkspaceId) {
            return "workspace";
        }
        return "tab";
    }, [tabScopeOverride, rotationConfig.defaultHistoryScope, detectedWorkspaceId]);

    const effectiveWorkspaceId = effectiveScope === "workspace" ? detectedWorkspaceId : undefined;

    useEffect(() => {
        void getSummaryHistory(effectiveWorkspaceId, tabId, effectiveScope).then((list) =>
            setEntries(list)
        );
        return subscribeSummaryHistory(
            (list) => setEntries(list),
            tabId,
            effectiveWorkspaceId,
            effectiveScope
        );
    }, [tabId, effectiveWorkspaceId, effectiveScope]);

    const { projectInfo, currentTask, extraEntries } = useMemo(
        () => splitSummarySlots(entries),
        [entries]
    );

    const reloadCharCount = useMemo(
        () =>
            formatSummaryHistoryForReload(entries, null, {
                maxTotalChars: rotationConfig.maxReloadHistoryChars,
                projectInfoMaxChars: rotationConfig.projectInfoMaxChars,
                currentTaskMaxChars: rotationConfig.currentTaskMaxChars,
                noTruncate: rotationConfig.noTruncateHistory,
            }).length,
        [entries, rotationConfig]
    );

    const handleToggleTabScope = async (nextScope: HistoryScopeMode) => {
        if (typeof tabId !== "number") return;
        await setTabHistoryScopeOverride(tabId, nextScope);
        setTabScopeOverrideState(nextScope);
    };

    const startSlotEdit = (slot: PrimarySlot, currentEntry: SummaryHistoryEntry | null) => {
        setEditingTarget(`slot:${slot}`);
        setEditDraft(currentEntry?.summary || "");
    };

    const startEntryEdit = (entry: SummaryHistoryEntry) => {
        setEditingTarget(`entry:${entry.id}`);
        setEditDraft(entry.summary);
    };

    const saveSlotEdit = async (slot: PrimarySlot, currentEntry: SummaryHistoryEntry | null) => {
        const maxChars =
            slot === "project_info"
                ? rotationConfig.projectInfoMaxChars
                : rotationConfig.currentTaskMaxChars;
        const trimmed = editDraft.trim();
        if (!trimmed) {
            if (currentEntry) {
                const next = await deleteSummaryHistoryEntry(
                    currentEntry.id,
                    tabId,
                    effectiveWorkspaceId,
                    effectiveScope
                );
                setEntries(next);
            }
            setEditingTarget(null);
            setEditDraft("");
            return;
        }
        const next = await upsertSummarySlot({
            slot,
            summary: trimmed,
            turnStart: currentEntry?.turnStart ?? 1,
            turnEnd: currentEntry?.turnEnd ?? 1,
            maxChars,
            noTruncate: rotationConfig.noTruncateHistory,
            enabled: currentEntry?.enabled ?? true,
            source: "edited",
            provider: host,
            workspaceId: effectiveWorkspaceId,
            tabId,
            scope: effectiveScope,
        });
        setEntries(next);
        setEditingTarget(null);
        setEditDraft("");
    };

    const saveExtraEntryEdit = async (id: string) => {
        const next = await updateSummaryHistoryEntry(
            id,
            {
                summary: editDraft,
                maxChars: rotationConfig.currentTaskMaxChars,
                noTruncate: rotationConfig.noTruncateHistory,
            },
            tabId,
            effectiveWorkspaceId,
            effectiveScope
        );
        setEntries(next);
        setEditingTarget(null);
        setEditDraft("");
    };

    const toggleEnabled = async (entry: SummaryHistoryEntry) => {
        const next = await updateSummaryHistoryEntry(
            entry.id,
            { enabled: !entry.enabled },
            tabId,
            effectiveWorkspaceId,
            effectiveScope
        );
        setEntries(next);
    };

    const handleDelete = async (id: string) => {
        const next = await deleteSummaryHistoryEntry(
            id,
            tabId,
            effectiveWorkspaceId,
            effectiveScope
        );
        setEntries(next);
        if (editingTarget === `entry:${id}`) {
            setEditingTarget(null);
            setEditDraft("");
        }
    };

    const handleClearAll = async () => {
        const next = await clearSummaryHistory(tabId, effectiveWorkspaceId, effectiveScope);
        setEntries(next);
        setEditingTarget(null);
        setEditDraft("");
    };

    const renderPrimarySlot = (slot: PrimarySlot, entry: SummaryHistoryEntry | null) => {
        const meta = SLOT_META[slot];
        const maxChars =
            slot === "project_info"
                ? rotationConfig.projectInfoMaxChars
                : rotationConfig.currentTaskMaxChars;
        const isEditing = editingTarget === `slot:${slot}`;
        const charCount = isEditing ? editDraft.trim().length : entry?.summary.length ?? 0;
        const noTruncate = rotationConfig.noTruncateHistory;
        const overLimit = !noTruncate && charCount > maxChars;

        return (
            <div
                key={slot}
                className={`bg-slate-950/90 border rounded-lg p-2.5 flex flex-col gap-1.5 ${
                    !entry || entry.enabled ? "border-slate-800" : "border-slate-800/50 opacity-60"
                }`}
            >
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        {entry && (
                            <input
                                type="checkbox"
                                checked={entry.enabled}
                                onChange={() => void toggleEnabled(entry)}
                                title="Include when reapplying on init/new chat"
                                className="cursor-pointer"
                            />
                        )}
                        <span
                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded border font-semibold ${meta.badgeClass}`}
                        >
                            {meta.badge}
                        </span>
                        {entry && slot === "current_task" && (
                            <span className="text-[10px] font-mono text-slate-400">
                                Turns {entry.turnStart}-{entry.turnEnd}
                            </span>
                        )}
                        {entry?.source === "edited" && (
                            <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-amber-950/60 border border-amber-800/50 text-amber-300">
                                EDITED
                            </span>
                        )}
                        <span
                            className={`text-[9px] font-mono ${
                                overLimit ? "text-amber-300" : "text-slate-500"
                            }`}
                        >
                            {noTruncate ? `${charCount}c · full` : `${charCount}/${maxChars}c`}
                        </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                        {isEditing ? (
                            <>
                                <button
                                    type="button"
                                    onClick={() => void saveSlotEdit(slot, entry)}
                                    className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-mono text-[9px] cursor-pointer"
                                >
                                    Save
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setEditingTarget(null);
                                        setEditDraft("");
                                    }}
                                    className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 font-mono text-[9px] cursor-pointer"
                                >
                                    Cancel
                                </button>
                            </>
                        ) : (
                            <button
                                type="button"
                                onClick={() => startSlotEdit(slot, entry)}
                                className="px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 font-mono text-[9px] cursor-pointer"
                            >
                                {entry ? "Edit" : "+ Set"}
                            </button>
                        )}
                        {entry && !isEditing && (
                            <button
                                type="button"
                                onClick={() => void handleDelete(entry.id)}
                                className="px-1.5 py-0.5 rounded bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 font-mono text-[9px] cursor-pointer"
                            >
                                Clear
                            </button>
                        )}
                    </div>
                </div>

                {isEditing ? (
                    <div className="flex flex-col gap-1">
                        <textarea
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            rows={compact ? 4 : 5}
                            placeholder={
                                noTruncate
                                    ? `Enter ${meta.title.toLowerCase()} (full plan, no truncation)...`
                                    : `Enter ${meta.title.toLowerCase()} (max ${maxChars} chars)...`
                            }
                            className="w-full bg-slate-900 border border-cyan-500/50 rounded px-2 py-1.5 font-mono text-[11px] text-slate-100 focus:outline-none"
                        />
                        {overLimit && (
                            <span className="text-[10px] font-mono text-amber-300">
                                Exceeds limit ({maxChars} chars) — will truncate cleanly on save.
                            </span>
                        )}
                    </div>
                ) : entry ? (
                    <pre className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-mono text-[11px] text-slate-200 leading-relaxed m-0">
                        {entry.summary}
                    </pre>
                ) : (
                    <p className="text-[10px] font-mono text-slate-500 m-0 leading-snug">
                        {meta.emptyHint}
                    </p>
                )}
            </div>
        );
    };

    return (
        <div
            className={`flex flex-col min-w-0 w-full ${
                compact ? "h-[360px] max-h-[360px] overflow-hidden" : "gap-2"
            }`}
        >
            <div
                className={`sticky top-0 z-10 shrink-0 bg-slate-950 flex flex-col gap-1.5 ${
                    compact ? "pb-2 mb-2 border-b border-slate-800/80" : "py-2 border-b border-slate-800/80"
                }`}
            >
                <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                        <div className="text-[11px] font-mono uppercase tracking-wider text-slate-300 font-semibold truncate">
                            {rotationConfig.noTruncateHistory
                                ? `History Slots (${reloadCharCount} chars · Full)`
                                : `History Slots (${reloadCharCount}/${rotationConfig.maxReloadHistoryChars} chars)`}
                        </div>
                        <p className="text-[10px] text-slate-400 leading-snug">
                            Batch every {rotationConfig.summaryIntervalTurns} turns ·{" "}
                            {effectiveScope === "workspace" && effectiveWorkspaceId
                                ? `Workspace: ${effectiveWorkspaceId}`
                                : typeof tabId === "number"
                                ? `Tab #${tabId} only`
                                : "Global"}
                        </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                        {entries.length > 0 && (
                            <button
                                type="button"
                                onClick={handleClearAll}
                                className="px-2 py-1 rounded bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 font-mono text-[10px] cursor-pointer"
                            >
                                Clear All
                            </button>
                        )}
                    </div>
                </div>

                {(typeof tabId === "number" || knownWorkspaces.length > 0) && (
                    <div className="flex items-center justify-between gap-1.5 text-[9px] font-mono">
                        <div className="flex items-center gap-1 min-w-0">
                            {knownWorkspaces.length > 0 && effectiveScope === "workspace" ? (
                                <select
                                    value={detectedWorkspaceId || ""}
                                    onChange={(e) => setDetectedWorkspaceId(e.target.value || undefined)}
                                    className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-cyan-300 max-w-[165px] truncate"
                                >
                                    {!detectedWorkspaceId && <option value="">Select workspace...</option>}
                                    {knownWorkspaces.map((ws) => (
                                        <option key={ws} value={ws}>
                                            WS: {ws}
                                        </option>
                                    ))}
                                </select>
                            ) : (
                                <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300 truncate max-w-[165px]">
                                    {detectedWorkspaceId ? `WS: ${detectedWorkspaceId}` : "WS: auto"}
                                </span>
                            )}
                        </div>
                        {typeof tabId === "number" && (
                            <div className="flex items-center bg-slate-900 border border-slate-800 rounded p-0.5 shrink-0">
                                <button
                                    type="button"
                                    disabled={!detectedWorkspaceId}
                                    onClick={() => void handleToggleTabScope("workspace")}
                                    title={
                                        detectedWorkspaceId
                                            ? `Use Workspace (${detectedWorkspaceId}) history`
                                            : "Waiting for workspace auto-detection"
                                    }
                                    className={`px-1.5 py-0.5 rounded cursor-pointer disabled:opacity-40 ${
                                        effectiveScope === "workspace"
                                            ? "bg-emerald-500/20 text-emerald-300"
                                            : "text-slate-400 hover:text-slate-200"
                                    }`}
                                >
                                    Workspace
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handleToggleTabScope("tab")}
                                    title={`Isolate history strictly for Tab #${tabId}`}
                                    className={`px-1.5 py-0.5 rounded cursor-pointer ${
                                        effectiveScope === "tab"
                                            ? "bg-cyan-500/20 text-cyan-300"
                                            : "text-slate-400 hover:text-slate-200"
                                    }`}
                                >
                                    Tab #{tabId}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>

            <div className={compact ? "flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pr-0.5" : "flex flex-col gap-2"}>
                {renderPrimarySlot("project_info", projectInfo)}
                {renderPrimarySlot("current_task", currentTask)}

                {extraEntries.length > 0 && (
                    <div className="mt-1 pt-2 border-t border-slate-800/70 flex flex-col gap-1.5">
                        <div className="text-[10px] font-mono uppercase text-slate-500">
                            Legacy / Extra Notes ({extraEntries.length})
                        </div>
                        {extraEntries.map((entry) => {
                            const isEditing = editingTarget === `entry:${entry.id}`;
                            return (
                                <div
                                    key={entry.id}
                                    className={`bg-slate-950/70 border rounded-lg p-2 flex flex-col gap-1 ${
                                        entry.enabled ? "border-slate-800" : "border-slate-800/50 opacity-60"
                                    }`}
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                            <input
                                                type="checkbox"
                                                checked={entry.enabled}
                                                onChange={() => void toggleEnabled(entry)}
                                                className="cursor-pointer"
                                            />
                                            <span className="text-[10px] font-mono text-slate-400">
                                                {entry.source === "manual"
                                                    ? "Manual"
                                                    : `Turns ${entry.turnStart}-${entry.turnEnd}`}
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-1">
                                            {isEditing ? (
                                                <>
                                                    <button
                                                        type="button"
                                                        onClick={() => void saveExtraEntryEdit(entry.id)}
                                                        className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-mono text-[9px] cursor-pointer"
                                                    >
                                                        Save
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditingTarget(null)}
                                                        className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 font-mono text-[9px] cursor-pointer"
                                                    >
                                                        Cancel
                                                    </button>
                                                </>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => startEntryEdit(entry)}
                                                    className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 font-mono text-[9px] cursor-pointer"
                                                >
                                                    Edit
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => void handleDelete(entry.id)}
                                                className="px-1.5 py-0.5 rounded bg-rose-500/10 border border-rose-500/30 text-rose-300 font-mono text-[9px] cursor-pointer"
                                            >
                                                Del
                                            </button>
                                        </div>
                                    </div>
                                    {isEditing ? (
                                        <textarea
                                            value={editDraft}
                                            onChange={(e) => setEditDraft(e.target.value)}
                                            rows={3}
                                            className="w-full bg-slate-900 border border-cyan-500/50 rounded px-2 py-1 font-mono text-[11px] text-slate-100 focus:outline-none"
                                        />
                                    ) : (
                                        <pre className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-mono text-[11px] text-slate-300 leading-relaxed m-0">
                                            {entry.summary}
                                        </pre>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
};
