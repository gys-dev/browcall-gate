import React, { useEffect, useState } from "react";
import {
    appendSummaryHistoryEntry,
    clearSummaryHistory,
    deleteSummaryHistoryEntry,
    getSummaryHistory,
    subscribeSummaryHistory,
    SummaryHistoryEntry,
    updateSummaryHistoryEntry,
} from "../../common/context-rotation";

interface SummaryHistoryPanelProps {
    compact?: boolean;
}

export const SummaryHistoryPanel: React.FC<SummaryHistoryPanelProps> = ({ compact = false }) => {
    const [entries, setEntries] = useState<SummaryHistoryEntry[]>([]);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editDraft, setEditDraft] = useState("");
    const [addingNew, setAddingNew] = useState(false);
    const [newDraft, setNewDraft] = useState("");

    useEffect(() => {
        void getSummaryHistory().then((list) => setEntries(list));
        return subscribeSummaryHistory((list) => setEntries(list));
    }, []);

    const startEdit = (entry: SummaryHistoryEntry) => {
        setEditingId(entry.id);
        setEditDraft(entry.summary);
    };

    const saveEdit = async (id: string) => {
        const next = await updateSummaryHistoryEntry(id, { summary: editDraft });
        setEntries(next);
        setEditingId(null);
        setEditDraft("");
    };

    const toggleEnabled = async (entry: SummaryHistoryEntry) => {
        const next = await updateSummaryHistoryEntry(entry.id, { enabled: !entry.enabled });
        setEntries(next);
    };

    const handleDelete = async (id: string) => {
        const next = await deleteSummaryHistoryEntry(id);
        setEntries(next);
        if (editingId === id) {
            setEditingId(null);
            setEditDraft("");
        }
    };

    const handleAddManual = async () => {
        if (!newDraft.trim()) return;
        const next = await appendSummaryHistoryEntry({
            summary: newDraft.trim(),
            turnStart: 1,
            turnEnd: 1,
            enabled: true,
            source: "manual",
        });
        setEntries(next);
        setNewDraft("");
        setAddingNew(false);
    };

    const handleClearAll = async () => {
        const next = await clearSummaryHistory();
        setEntries(next);
        setEditingId(null);
    };

    return (
        <div
            className={`flex flex-col min-w-0 w-full ${
                compact ? "h-[360px] max-h-[360px] overflow-hidden" : "gap-2"
            }`}
        >
            <div
                className={`sticky top-0 z-10 shrink-0 bg-slate-950 flex items-center justify-between gap-2 ${
                    compact ? "pb-2 mb-2 border-b border-slate-800/80" : "py-2 border-b border-slate-800/80"
                }`}
            >
                <div className="min-w-0">
                    <div className="text-[11px] font-mono uppercase tracking-wider text-slate-300 font-semibold truncate">
                        Summary History ({entries.filter((e) => e.enabled).length}/{entries.length} active)
                    </div>
                    <p className="text-[10px] text-slate-400 leading-snug">
                        Auto-saved every 5 conversations. Edit or toggle entries to control what reapplies on tab switch.
                    </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    <button
                        type="button"
                        onClick={() => setAddingNew((v) => !v)}
                        className="px-2 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 font-mono text-[10px] cursor-pointer"
                    >
                        {addingNew ? "Cancel" : "+ Add"}
                    </button>
                    {entries.length > 0 && (
                        <button
                            type="button"
                            onClick={handleClearAll}
                            className="px-2 py-1 rounded bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 font-mono text-[10px] cursor-pointer"
                        >
                            Clear
                        </button>
                    )}
                </div>
            </div>

            <div className={compact ? "flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pr-0.5" : "flex flex-col gap-2"}>

            {addingNew && (
                <div className="bg-slate-950 border border-slate-800 rounded-lg p-2 flex flex-col gap-1.5">
                    <textarea
                        value={newDraft}
                        onChange={(e) => setNewDraft(e.target.value)}
                        rows={3}
                        placeholder="Add custom context summary to reapply on next switch..."
                        className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-1.5 font-mono text-[11px] text-slate-100 focus:outline-none focus:border-cyan-500"
                    />
                    <div className="flex justify-end">
                        <button
                            type="button"
                            onClick={handleAddManual}
                            className="px-2.5 py-1 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono text-[10px] font-bold cursor-pointer"
                        >
                            Save Note
                        </button>
                    </div>
                </div>
            )}

            {entries.length === 0 ? (
                <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-3 text-[11px] font-mono text-slate-400 text-center">
                    No summary history yet. Summaries are auto-saved every 5 conversations or via Summarize.
                </div>
            ) : (
                entries.map((entry) => {
                    const isEditing = editingId === entry.id;
                    return (
                        <div
                            key={entry.id}
                            className={`bg-slate-950/90 border rounded-lg p-2.5 flex flex-col gap-1.5 ${
                                entry.enabled ? "border-slate-800" : "border-slate-800/50 opacity-60"
                            }`}
                        >
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <input
                                        type="checkbox"
                                        checked={entry.enabled}
                                        onChange={() => void toggleEnabled(entry)}
                                        title="Include when reapplying on tab switch"
                                        className="cursor-pointer"
                                    />
                                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-cyan-300">
                                        {entry.source === "manual"
                                            ? "Manual"
                                            : `Turns ${entry.turnStart}-${entry.turnEnd}`}
                                    </span>
                                    {entry.source === "edited" && (
                                        <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-amber-950/60 border border-amber-800/50 text-amber-300">
                                            EDITED
                                        </span>
                                    )}
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    {isEditing ? (
                                        <>
                                            <button
                                                type="button"
                                                onClick={() => void saveEdit(entry.id)}
                                                className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-mono text-[9px] cursor-pointer"
                                            >
                                                Save
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setEditingId(null)}
                                                className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 font-mono text-[9px] cursor-pointer"
                                            >
                                                Cancel
                                            </button>
                                        </>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => startEdit(entry)}
                                            className="px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 font-mono text-[9px] cursor-pointer"
                                        >
                                            Edit
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => void handleDelete(entry.id)}
                                        className="px-1.5 py-0.5 rounded bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 font-mono text-[9px] cursor-pointer"
                                    >
                                        Del
                                    </button>
                                </div>
                            </div>

                            {isEditing ? (
                                <textarea
                                    value={editDraft}
                                    onChange={(e) => setEditDraft(e.target.value)}
                                    rows={compact ? 4 : 5}
                                    className="w-full bg-slate-900 border border-cyan-500/50 rounded px-2 py-1.5 font-mono text-[11px] text-slate-100 focus:outline-none"
                                />
                            ) : (
                                <pre className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-mono text-[11px] text-slate-200 leading-relaxed m-0">
                                    {entry.summary}
                                </pre>
                            )}
                        </div>
                    );
                })
            )}
            </div>
        </div>
    );
};
