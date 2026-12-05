import React, { useEffect, useState } from "react";
import { ConnectWindowEnum } from "interfaces";
import { Host } from "../../common/interface";
import {
    countCustomizedFields,
    getSelectorOverrides,
    PROVIDER_DISPLAY_NAMES,
    SELECTOR_STORAGE_KEY,
    SelectorOverridesByHost,
    SelectorTestResult,
} from "../../common/selectors";

interface SelectorSummaryCardProps {
    host: Host;
    tabId?: number;
}

export const SelectorSummaryCard: React.FC<SelectorSummaryCardProps> = ({
    host,
    tabId,
}) => {
    const [customCount, setCustomCount] = useState<number>(0);
    const [healthResults, setHealthResults] = useState<SelectorTestResult[] | null>(null);
    const [checking, setChecking] = useState(false);
    const [statusError, setStatusError] = useState<string | null>(null);

    useEffect(() => {
        let mounted = true;

        const refreshCount = async () => {
            const overrides = await getSelectorOverrides();
            if (mounted) {
                setCustomCount(countCustomizedFields(host, overrides));
            }
        };

        void refreshCount();

        const handleStorageChange = (
            changes: { [key: string]: chrome.storage.StorageChange },
            areaName: string
        ) => {
            if (areaName !== "local" || !changes[SELECTOR_STORAGE_KEY]) return;
            const next = (changes[SELECTOR_STORAGE_KEY].newValue || {}) as SelectorOverridesByHost;
            setCustomCount(countCustomizedFields(host, next));
        };

        chrome.storage.onChanged.addListener(handleStorageChange);
        return () => {
            mounted = false;
            chrome.storage.onChanged.removeListener(handleStorageChange);
        };
    }, [host]);

    const handleCheckHealth = () => {
        if (!tabId) return;
        setChecking(true);
        setStatusError(null);

        chrome.tabs.sendMessage(
            tabId,
            { source: ConnectWindowEnum.TestSelectors },
            (response) => {
                setChecking(false);
                if (chrome.runtime.lastError || !response?.ok) {
                    setStatusError("Reload the AI tab to connect selector inspector.");
                    setHealthResults(null);
                    return;
                }
                setHealthResults(response.results || []);
            }
        );
    };

    const handleStartPicker = (fieldKey?: string) => {
        if (!tabId) return;
        setStatusError(null);

        chrome.tabs.sendMessage(
            tabId,
            {
                source: ConnectWindowEnum.StartSelectorPicker,
                payload: fieldKey ? { fieldKey } : {},
            },
            () => {
                if (chrome.runtime.lastError) {
                    setStatusError("Reload the AI tab to launch element picker.");
                    return;
                }
                window.close();
            }
        );
    };

    const handleOpenOptions = () => {
        chrome.runtime.openOptionsPage();
    };

    const matchedCount = healthResults
        ? healthResults.filter((r) => r.matchCount > 0).length
        : 0;

    return (
        <div className="bg-slate-900/90 rounded-lg border border-slate-800 p-3 mt-2 shadow-inner">
            <div className="flex items-center justify-between mb-2">
                <div className="flex flex-col">
                    <span className="text-[10px] uppercase font-mono tracking-wider text-slate-400 font-semibold">
                        DOM Selectors
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">
                        {PROVIDER_DISPLAY_NAMES[host]}
                    </span>
                </div>
                <span
                    className={`text-[9px] font-mono px-1.5 py-0.5 rounded border ${
                        customCount > 0
                            ? "text-amber-300 bg-amber-950/60 border-amber-800/60"
                            : "text-slate-300 bg-slate-950 border-slate-800"
                    }`}
                >
                    {customCount > 0 ? `CUSTOM (${customCount})` : "DEFAULT"}
                </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
                <button
                    type="button"
                    disabled={!tabId || checking}
                    onClick={handleCheckHealth}
                    className="py-1.5 px-2 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-200 font-mono text-[10px] font-semibold uppercase tracking-wide transition-colors cursor-pointer disabled:opacity-50"
                >
                    {checking ? "Checking..." : "Check Health"}
                </button>
                <button
                    type="button"
                    disabled={!tabId}
                    onClick={() => handleStartPicker()}
                    className="py-1.5 px-2 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-300 font-mono text-[10px] font-semibold uppercase tracking-wide transition-colors cursor-pointer disabled:opacity-50"
                >
                    Pick Element
                </button>
            </div>

            {statusError && (
                <div className="mt-2 text-[10px] font-mono text-rose-400 bg-rose-950/40 border border-rose-900/50 px-2 py-1 rounded">
                    {statusError}
                </div>
            )}

            {healthResults && (
                <div className="mt-2.5 bg-slate-950/90 border border-slate-800/80 rounded p-2">
                    <div className="flex items-center justify-between mb-1.5 pb-1 border-b border-slate-800/80">
                        <span className="text-[10px] font-mono text-slate-400">
                            Matched Fields
                        </span>
                        <span className="text-[10px] font-mono font-bold text-cyan-400">
                            {matchedCount}/{healthResults.length}
                        </span>
                    </div>
                    <div className="flex flex-col gap-1 max-h-36 overflow-y-auto pr-0.5">
                        {healthResults.map((item) => (
                            <div
                                key={item.key}
                                className="flex items-center justify-between gap-1.5 text-[10px] font-mono py-0.5"
                            >
                                <span className="text-slate-300 truncate" title={item.key}>
                                    {item.key}
                                </span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <span
                                        className={`px-1.5 py-0.2 rounded ${
                                            !item.validSyntax
                                                ? "bg-rose-950/70 text-rose-400"
                                                : item.matchCount > 0
                                                ? "bg-emerald-950/60 text-emerald-400"
                                                : "bg-amber-950/60 text-amber-300"
                                        }`}
                                    >
                                        {!item.validSyntax ? "ERR" : `${item.matchCount}`}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => handleStartPicker(item.key)}
                                        className="text-[9px] text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
                                    >
                                        Pick
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            <button
                type="button"
                onClick={handleOpenOptions}
                className="w-full mt-2 py-1.5 px-3 rounded bg-slate-800/80 hover:bg-slate-800 border border-slate-700/80 text-slate-200 font-mono text-[10px] font-semibold tracking-wider uppercase transition-colors cursor-pointer"
            >
                Configure Selectors
            </button>
        </div>
    );
};
