import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ConnectWindowEnum } from "interfaces";
import { Host } from "../common/interface";
import {
    getDeveloperMode,
    setDeveloperMode,
    subscribeDeveloperMode,
} from "../common/developer-mode";
import {
    areSelectorValuesEqual,
    countCustomizedFields,
    DEFAULT_SELECTORS,
    exportAllOverrides,
    getResolvedSelectors,
    getSelectorOverrides,
    importOverrides,
    PROVIDER_DISPLAY_NAMES,
    ProviderSelectorMap,
    resetProviderSelectors,
    resolveHostSelectors,
    saveProviderSelectors,
    SELECTOR_FIELD_META,
    SELECTOR_STORAGE_KEY,
    SelectorOverridesByHost,
    SelectorTestResult,
    SelectorValue,
    validateSelectorValue,
} from "../common/selectors";
import {
    ContextRotationConfig,
    ContextSwitchMode,
    DEFAULT_CONTEXT_ROTATION_CONFIG,
    getContextRotationConfig,
    HistoryScopeMode,
    resetContextRotationConfig,
    saveContextRotationConfig,
    subscribeContextRotationConfig,
} from "../common/context-rotation";
import { SummaryHistoryPanel } from "../app-ui/components/SummaryHistoryPanel";

const ALL_HOSTS: Host[] = [
    Host.ChatGPT,
    Host.Claude,
    Host.Gemini,
    Host.PerplexityAI,
];

function formatDraftValue(value: SelectorValue | undefined): string {
    if (!value) return "";
    return Array.isArray(value) ? value.join("\n") : value;
}

function parseDraftValue(raw: string, multiple?: boolean): SelectorValue {
    const lines = raw
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
    if (lines.length === 0) return "";
    if (multiple || lines.length > 1) {
        return lines;
    }
    return lines[0];
}

export const OptionsApp: React.FC = () => {
    const [selectedHost, setSelectedHost] = useState<Host>(Host.ChatGPT);
    const [overrides, setOverrides] = useState<SelectorOverridesByHost>({});
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    const [testResults, setTestResults] = useState<Record<string, SelectorTestResult>>({});
    const [activeTabId, setActiveTabId] = useState<number | null>(null);
    const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

    const [importOpen, setImportOpen] = useState(false);
    const [importText, setImportText] = useState("");
    const [developerMode, setDevModeState] = useState(false);
    const [rotationConfig, setRotationConfig] = useState<ContextRotationConfig>({
        ...DEFAULT_CONTEXT_ROTATION_CONFIG,
    });

    useEffect(() => {
        void getDeveloperMode().then((enabled) => setDevModeState(enabled));
        return subscribeDeveloperMode((enabled) => setDevModeState(enabled));
    }, []);

    useEffect(() => {
        void getContextRotationConfig(selectedHost).then((cfg) => setRotationConfig(cfg));
        return subscribeContextRotationConfig((cfg) => setRotationConfig(cfg), selectedHost);
    }, [selectedHost]);

    const loadHostDrafts = useCallback(async (host: Host, knownOverrides?: SelectorOverridesByHost) => {
        const resolved = knownOverrides
            ? resolveHostSelectors(host, knownOverrides)
            : await getResolvedSelectors(host);
        const nextDrafts: Record<string, string> = {};
        for (const meta of SELECTOR_FIELD_META[host]) {
            nextDrafts[meta.key] = formatDraftValue(resolved[meta.key]);
        }
        setDrafts(nextDrafts);
    }, []);

    useEffect(() => {
        let mounted = true;
        const init = async () => {
            const loaded = await getSelectorOverrides();
            if (!mounted) return;
            setOverrides(loaded);
            await loadHostDrafts(selectedHost, loaded);
        };
        void init();

        const handleChange = (
            changes: { [key: string]: chrome.storage.StorageChange },
            areaName: string
        ) => {
            if (areaName !== "local" || !changes[SELECTOR_STORAGE_KEY]) return;
            const next = (changes[SELECTOR_STORAGE_KEY].newValue || {}) as SelectorOverridesByHost;
            setOverrides(next);
            void loadHostDrafts(selectedHost, next);
        };

        chrome.storage.onChanged.addListener(handleChange);
        return () => {
            mounted = false;
            chrome.storage.onChanged.removeListener(handleChange);
        };
    }, [selectedHost, loadHostDrafts]);

    useEffect(() => {
        setTestResults({});
        setActiveTabId(null);
    }, [selectedHost]);

    const fieldMeta = useMemo(() => SELECTOR_FIELD_META[selectedHost] || [], [selectedHost]);

    const validationErrors = useMemo(() => {
        const errs: Record<string, string> = {};
        for (const meta of fieldMeta) {
            const parsed = parseDraftValue(drafts[meta.key] || "", meta.multiple);
            const res = validateSelectorValue(parsed);
            if (!res.valid && res.error) {
                errs[meta.key] = res.error;
            }
        }
        return errs;
    }, [drafts, fieldMeta]);

    const hasValidationErrors = Object.keys(validationErrors).length > 0;

    const isDirty = useMemo(() => {
        const saved = resolveHostSelectors(selectedHost, overrides);
        return fieldMeta.some((meta) => {
            const draftVal = parseDraftValue(drafts[meta.key] || "", meta.multiple);
            return !areSelectorValuesEqual(draftVal, saved[meta.key]);
        });
    }, [drafts, fieldMeta, overrides, selectedHost]);

    const findOpenProviderTab = async (host: Host): Promise<number | null> => {
        const patterns =
            host === Host.PerplexityAI
                ? ["https://www.perplexity.ai/*", "https://perplexity.ai/*"]
                : [`https://${host}/*`];
        const tabs = await chrome.tabs.query({ url: patterns });
        return tabs[0]?.id ?? null;
    };

    const handleSave = async () => {
        if (hasValidationErrors) {
            setNotice({ type: "err", text: "Fix CSS selector syntax errors before saving." });
            return;
        }
        const nextMap: ProviderSelectorMap = {};
        for (const meta of fieldMeta) {
            nextMap[meta.key] = parseDraftValue(drafts[meta.key] || "", meta.multiple);
        }
        await saveProviderSelectors(selectedHost, nextMap);
        const updatedOverrides = await getSelectorOverrides();
        setOverrides(updatedOverrides);
        setNotice({
            type: "ok",
            text: `Saved ${PROVIDER_DISPLAY_NAMES[selectedHost]} selectors and applied live.`,
        });
    };

    const handleResetField = (key: string) => {
        const def = DEFAULT_SELECTORS[selectedHost]?.[key];
        setDrafts((prev) => ({
            ...prev,
            [key]: formatDraftValue(def),
        }));
    };

    const handleResetProvider = async () => {
        await resetProviderSelectors(selectedHost);
        const updatedOverrides = await getSelectorOverrides();
        setOverrides(updatedOverrides);
        await loadHostDrafts(selectedHost, updatedOverrides);
        setNotice({
            type: "ok",
            text: `Reset ${PROVIDER_DISPLAY_NAMES[selectedHost]} to built-in defaults.`,
        });
    };

    const handleTestOpenTab = async () => {
        const tabId = await findOpenProviderTab(selectedHost);
        if (!tabId) {
            setNotice({
                type: "err",
                text: `No open ${selectedHost} tab found. Open the AI site in a tab first.`,
            });
            return;
        }
        setActiveTabId(tabId);
        chrome.tabs.sendMessage(
            tabId,
            { source: ConnectWindowEnum.TestSelectors },
            (response) => {
                if (chrome.runtime.lastError || !response?.ok) {
                    setNotice({
                        type: "err",
                        text: `Could not reach content script on ${selectedHost} tab. Try refreshing that tab.`,
                    });
                    return;
                }
                const byKey: Record<string, SelectorTestResult> = {};
                for (const item of response.results as SelectorTestResult[]) {
                    byKey[item.key] = item;
                }
                setTestResults(byKey);
                setNotice({
                    type: "ok",
                    text: `Tested selectors against live ${selectedHost} tab (#${tabId}).`,
                });
            }
        );
    };

    const handleHighlightOnTab = async (key: string, multiple?: boolean) => {
        const tabId = activeTabId ?? (await findOpenProviderTab(selectedHost));
        if (!tabId) {
            setNotice({
                type: "err",
                text: `No open ${selectedHost} tab found to highlight elements.`,
            });
            return;
        }
        const selector = parseDraftValue(drafts[key] || "", multiple);
        chrome.tabs.sendMessage(
            tabId,
            {
                source: ConnectWindowEnum.HighlightSelector,
                payload: { selector },
            },
            (res) => {
                if (chrome.runtime.lastError) {
                    setNotice({ type: "err", text: "Failed to highlight on tab. Refresh tab and retry." });
                    return;
                }
                setNotice({
                    type: "ok",
                    text: `Highlighted ${res?.count ?? 0} element(s) for "${key}" on ${selectedHost} tab.`,
                });
            }
        );
    };

    const handlePickOnTab = async (key: string) => {
        const tabId = activeTabId ?? (await findOpenProviderTab(selectedHost));
        if (!tabId) {
            setNotice({
                type: "err",
                text: `Open a ${selectedHost} tab first to launch the element picker.`,
            });
            return;
        }
        await chrome.tabs.update(tabId, { active: true });
        chrome.tabs.sendMessage(tabId, {
            source: ConnectWindowEnum.StartSelectorPicker,
            payload: { fieldKey: key },
        });
    };

    const handleExportJson = async () => {
        const json = await exportAllOverrides();
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "browcall-selectors.json";
        link.click();
        URL.revokeObjectURL(url);
        setNotice({ type: "ok", text: "Exported selector overrides to browcall-selectors.json." });
    };

    const handleImportSubmit = async () => {
        try {
            const imported = await importOverrides(importText);
            setOverrides(imported);
            await loadHostDrafts(selectedHost, imported);
            setImportOpen(false);
            setImportText("");
            setNotice({ type: "ok", text: "Imported selector overrides and applied live." });
        } catch (err) {
            setNotice({
                type: "err",
                text: err instanceof Error ? err.message : "Failed to import JSON",
            });
        }
    };

    const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === "string") {
                setImportText(reader.result);
            }
        };
        reader.readAsText(file);
    };

    return (
        <div className="min-h-screen bg-slate-950 text-slate-100">
            <header className="border-b border-slate-800 bg-slate-900/70 backdrop-blur">
                <div className="max-w-6xl mx-auto px-6 py-4 flex flex-wrap items-center justify-between gap-4">
                    <div>
                        <div className="flex items-center gap-2.5">
                            <span className="w-2.5 h-2.5 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.6)]" />
                            <h1 className="font-mono text-base font-bold tracking-wider uppercase">
                                Browcall Selector Configuration
                            </h1>
                        </div>
                        <p className="text-xs text-slate-400 mt-1">
                            Override DOM selectors per AI provider without rebuilding the extension. Changes hot-reload into open tabs.
                        </p>
                    </div>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                const next = !developerMode;
                                setDevModeState(next);
                                void setDeveloperMode(next);
                            }}
                            className={`px-3 py-1.5 rounded border font-mono text-xs cursor-pointer ${
                                developerMode
                                    ? "bg-cyan-950/60 border-cyan-600/60 text-cyan-300"
                                    : "bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200"
                            }`}
                        >
                            Developer Tab: {developerMode ? "ON" : "OFF"}
                        </button>
                        <button
                            type="button"
                            onClick={handleExportJson}
                            className="px-3 py-1.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 font-mono text-xs text-slate-200 cursor-pointer"
                        >
                            Export JSON
                        </button>
                        <button
                            type="button"
                            onClick={() => setImportOpen((v) => !v)}
                            className="px-3 py-1.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 font-mono text-xs text-cyan-300 cursor-pointer"
                        >
                            Import JSON
                        </button>
                    </div>
                </div>
            </header>

            <main className="max-w-6xl mx-auto px-6 py-6 grid grid-cols-1 md:grid-cols-[240px_1fr] gap-6">
                <aside className="flex flex-col gap-2">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 px-1">
                        Providers
                    </span>
                    {ALL_HOSTS.map((host) => {
                        const count = countCustomizedFields(host, overrides);
                        const active = host === selectedHost;
                        return (
                            <button
                                key={host}
                                type="button"
                                onClick={() => setSelectedHost(host)}
                                className={`flex items-center justify-between px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                                    active
                                        ? "bg-cyan-950/40 border-cyan-500/60 text-cyan-200"
                                        : "bg-slate-900/60 border-slate-800 text-slate-300 hover:bg-slate-900"
                                }`}
                            >
                                <div>
                                    <div className="text-xs font-semibold">
                                        {PROVIDER_DISPLAY_NAMES[host]}
                                    </div>
                                    <div className="text-[10px] font-mono text-slate-500">
                                        {host}
                                    </div>
                                </div>
                                {count > 0 && (
                                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-800/60 text-amber-300">
                                        {count}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </aside>

                <section className="flex flex-col gap-4">
                    {notice && (
                        <div
                            className={`px-3.5 py-2.5 rounded-lg border font-mono text-xs flex items-center justify-between ${
                                notice.type === "ok"
                                    ? "bg-emerald-950/40 border-emerald-800/60 text-emerald-300"
                                    : "bg-rose-950/40 border-rose-800/60 text-rose-300"
                            }`}
                        >
                            <span>{notice.text}</span>
                            <button
                                type="button"
                                onClick={() => setNotice(null)}
                                className="text-slate-400 hover:text-slate-200 ml-3 cursor-pointer"
                            >
                                ×
                            </button>
                        </div>
                    )}

                    {importOpen && (
                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 flex flex-col gap-3">
                            <div className="flex items-center justify-between">
                                <span className="font-mono text-xs font-semibold uppercase text-cyan-300">
                                    Import Selector Overrides JSON
                                </span>
                                <input
                                    type="file"
                                    accept=".json,application/json"
                                    onChange={handleImportFile}
                                    className="text-xs text-slate-400"
                                />
                            </div>
                            <textarea
                                value={importText}
                                onChange={(e) => setImportText(e.target.value)}
                                rows={6}
                                placeholder='{"version": 1, "overrides": {"chatgpt.com": {"inputP": "#prompt-textarea p"}}}'
                                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                            />
                            <div className="flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setImportOpen(false)}
                                    className="px-3 py-1.5 rounded border border-slate-700 text-xs font-mono text-slate-300 cursor-pointer"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={handleImportSubmit}
                                    className="px-3 py-1.5 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono text-xs font-bold cursor-pointer"
                                >
                                    Apply Import
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h2 className="text-sm font-bold text-slate-100">
                                {PROVIDER_DISPLAY_NAMES[selectedHost]}
                            </h2>
                            <p className="text-xs text-slate-400">
                                {fieldMeta.length} configurable selector fields
                            </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={handleTestOpenTab}
                                className="px-3 py-1.5 rounded bg-slate-950 hover:bg-slate-800 border border-slate-700 font-mono text-xs text-slate-200 cursor-pointer"
                            >
                                Test on Open Tab
                            </button>
                            <button
                                type="button"
                                onClick={handleResetProvider}
                                className="px-3 py-1.5 rounded bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 font-mono text-xs text-rose-300 cursor-pointer"
                            >
                                Reset Provider
                            </button>
                            <button
                                type="button"
                                disabled={!isDirty || hasValidationErrors}
                                onClick={handleSave}
                                className="px-4 py-1.5 rounded bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-mono text-xs font-bold uppercase cursor-pointer"
                            >
                                Save Changes
                            </button>
                        </div>
                    </div>

                    <div className="flex flex-col gap-3">
                        {fieldMeta.map((meta) => {
                            const draft = drafts[meta.key] ?? "";
                            const defaultVal = DEFAULT_SELECTORS[selectedHost]?.[meta.key];
                            const parsedDraft = parseDraftValue(draft, meta.multiple);
                            const isCustomized = !areSelectorValuesEqual(parsedDraft, defaultVal);
                            const syntaxErr = validationErrors[meta.key];
                            const test = testResults[meta.key];

                            return (
                                <div
                                    key={meta.key}
                                    className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 flex flex-col gap-2"
                                >
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                        <div>
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="text-xs font-semibold text-slate-100">
                                                    {meta.label}
                                                </span>
                                                <code className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-400">
                                                    {meta.key}
                                                </code>
                                                {meta.multiple && (
                                                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                                                        FALLBACK LIST
                                                    </span>
                                                )}
                                                {isCustomized && (
                                                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-800/60 text-amber-300">
                                                        CUSTOM
                                                    </span>
                                                )}
                                                {test && (
                                                    <span
                                                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                                            test.matchCount > 0
                                                                ? "bg-emerald-950/60 text-emerald-300"
                                                                : "bg-amber-950/60 text-amber-300"
                                                        }`}
                                                    >
                                                        {test.matchCount} match{test.matchCount === 1 ? "" : "es"}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-slate-400 mt-0.5">
                                                {meta.description}
                                                {meta.multiple ? " (Enter one CSS selector per line in fallback priority order.)" : ""}
                                            </p>
                                        </div>

                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => handleHighlightOnTab(meta.key, meta.multiple)}
                                                className="px-2 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 font-mono text-[10px] text-slate-300 cursor-pointer"
                                            >
                                                Highlight
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handlePickOnTab(meta.key)}
                                                className="px-2 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 font-mono text-[10px] text-cyan-300 cursor-pointer"
                                            >
                                                Pick on Tab
                                            </button>
                                            {isCustomized && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleResetField(meta.key)}
                                                    className="px-2 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 font-mono text-[10px] text-rose-300 cursor-pointer"
                                                >
                                                    Reset
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    {meta.multiple ? (
                                        <textarea
                                            value={draft}
                                            onChange={(e) =>
                                                setDrafts((prev) => ({
                                                    ...prev,
                                                    [meta.key]: e.target.value,
                                                }))
                                            }
                                            rows={Math.min(6, Math.max(2, draft.split("\n").length))}
                                            spellCheck={false}
                                            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                                        />
                                    ) : (
                                        <input
                                            type="text"
                                            value={draft}
                                            onChange={(e) =>
                                                setDrafts((prev) => ({
                                                    ...prev,
                                                    [meta.key]: e.target.value,
                                                }))
                                            }
                                            spellCheck={false}
                                            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                                        />
                                    )}

                                    {syntaxErr && (
                                        <div className="text-[11px] font-mono text-rose-400">
                                            {syntaxErr}
                                        </div>
                                    )}

                                    <div className="text-[10px] font-mono text-slate-500 truncate">
                                        Default: {formatDraftValue(defaultVal).replace(/\n/g, " | ")}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </section>

                <section className="mt-6 bg-slate-900/60 border border-slate-800 rounded-xl p-4 flex flex-col gap-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-sm font-semibold text-slate-100">
                                {PROVIDER_DISPLAY_NAMES[selectedHost]} Auto-Summary &amp; Context Limits
                            </h2>
                            <p className="text-xs text-slate-400">
                                Per-provider batch &amp; history limits (default 3 turns, stays in current tab).{" "}
                                {selectedHost !== Host.ChatGPT
                                    ? "Saved for upcoming provider rotation support."
                                    : "Batch 1 captures Project Info; subsequent batches update Current Task in-place."}
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={async () => {
                                const reset = await resetContextRotationConfig(selectedHost);
                                setRotationConfig(reset);
                                setNotice({
                                    type: "ok",
                                    text: `Reset ${PROVIDER_DISPLAY_NAMES[selectedHost]} auto-summary defaults.`,
                                });
                            }}
                            className="px-2.5 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 font-mono text-[10px] text-slate-300 cursor-pointer"
                        >
                            Reset {PROVIDER_DISPLAY_NAMES[selectedHost]} Defaults
                        </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <label className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 cursor-pointer">
                            <span className="text-slate-200">Enable Auto-Summary &amp; In-Tab Rotation</span>
                            <input
                                type="checkbox"
                                checked={rotationConfig.enabled}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { enabled: e.target.checked },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                            />
                        </label>

                        <label className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 cursor-pointer">
                            <span className="text-slate-200">Keep Full Plan &amp; History (No Truncate / No Skip)</span>
                            <input
                                type="checkbox"
                                checked={rotationConfig.noTruncateHistory}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { noTruncateHistory: e.target.checked },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                            />
                        </label>

                        <label className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 cursor-pointer">
                            <span className="text-slate-200">Clear History on User Disconnect</span>
                            <input
                                type="checkbox"
                                checked={rotationConfig.clearHistoryOnDisconnect}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { clearHistoryOnDisconnect: e.target.checked },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">Default History Scope</span>
                            <select
                                value={rotationConfig.defaultHistoryScope}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { defaultHistoryScope: e.target.value as HistoryScopeMode },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                            >
                                <option value="workspace">Workspace Based (Auto-Detected)</option>
                                <option value="tab">Individual Tab ID</option>
                            </select>
                        </label>

                        <label className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 cursor-pointer">
                            <span className="text-slate-200">Force Reset on &ldquo;Context window full&rdquo; Popup</span>
                            <input
                                type="checkbox"
                                checked={rotationConfig.forceSwitchOnPopup}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { forceSwitchOnPopup: e.target.checked },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">Switch Mode</span>
                            <select
                                value={rotationConfig.switchMode}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { switchMode: e.target.value as ContextSwitchMode },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                            >
                                <option value="in_tab_new_chat">Stay in Current Tab (In-Tab New Chat)</option>
                                <option value="new_chrome_tab">Open New Blank Chrome Tab (Auto-Pin)</option>
                            </select>
                        </label>

                        <label className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 cursor-pointer">
                            <span className="text-slate-200">Close Old Tab (New Chrome Tab Mode)</span>
                            <input
                                type="checkbox"
                                disabled={rotationConfig.switchMode !== "new_chrome_tab"}
                                checked={rotationConfig.closeOldTabOnSwitch}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { closeOldTabOnSwitch: e.target.checked },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">
                                Auto-Summarize Every N Turns (Batch)
                            </span>
                            <input
                                type="number"
                                min={1}
                                max={100}
                                value={rotationConfig.summaryIntervalTurns}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { summaryIntervalTurns: Number(e.target.value) },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">Reach Timeout per Attempt (ms)</span>
                            <input
                                type="number"
                                min={3000}
                                max={90000}
                                value={rotationConfig.reachTimeoutMs}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { reachTimeoutMs: Number(e.target.value) },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">
                                Project Info Max Chars
                            </span>
                            <input
                                type="number"
                                min={400}
                                max={3500}
                                value={rotationConfig.projectInfoMaxChars}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { projectInfoMaxChars: Number(e.target.value) },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">
                                Current Task Max Chars
                            </span>
                            <input
                                type="number"
                                min={400}
                                max={4500}
                                value={rotationConfig.currentTaskMaxChars}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { currentTaskMaxChars: Number(e.target.value) },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">
                                Max History Reload Chars (Init Tab)
                            </span>
                            <input
                                type="number"
                                min={1000}
                                max={7000}
                                value={rotationConfig.maxReloadHistoryChars}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { maxReloadHistoryChars: Number(e.target.value) },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">
                                Max System Prompt Chars on Reload
                            </span>
                            <input
                                type="number"
                                min={0}
                                max={3000}
                                value={rotationConfig.maxReloadSystemChars}
                                onChange={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { maxReloadSystemChars: Number(e.target.value) },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                            />
                        </label>

                        <label className="flex flex-col gap-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 md:col-span-2">
                            <span className="text-[10px] font-mono uppercase text-slate-400">
                                Custom Initial Project Context Prompt (Optional)
                            </span>
                            <span className="text-[11px] text-slate-400">
                                Appended alongside active MCP bridge project metadata on the first API turn when chat history is blank (capped on dispatch).
                            </span>
                            <textarea
                                rows={3}
                                value={rotationConfig.customInitialPrompt}
                                onChange={(e) => {
                                    const value = e.target.value;
                                    setRotationConfig((prev) => ({
                                        ...prev,
                                        customInitialPrompt: value,
                                    }));
                                }}
                                onBlur={async (e) => {
                                    const next = await saveContextRotationConfig(
                                        { customInitialPrompt: e.target.value },
                                        selectedHost
                                    );
                                    setRotationConfig(next);
                                }}
                                placeholder="e.g. Always follow repo coding standards, run unit tests after edits..."
                                className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                            />
                        </label>
                    </div>

                    <div className="pt-2 border-t border-slate-800">
                        <SummaryHistoryPanel host={selectedHost} />
                    </div>
                </section>
            </main>
        </div>
    );
};
