import React, { useState } from "react";
import { Host, SessionPayload } from "../../common/interface";
import { SelectorSummaryCard } from "./SelectorSummaryCard";

interface DeveloperTabProps {
    host?: Host;
    tabId?: number;
    session: SessionPayload | null;
    onDisableDevMode: () => void;
}

export const DeveloperTab: React.FC<DeveloperTabProps> = ({
    host,
    tabId,
    session,
    onDisableDevMode,
}) => {
    const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

    const apiPort = session?.apiPort || 8766;
    const apiMcpUrl = `http://localhost:${apiPort}/mcp`;
    const gatewayMcpUrl = "http://localhost:8767/mcp";

    const copyUrl = async (url: string) => {
        try {
            await navigator.clipboard.writeText(url);
            setCopiedUrl(url);
            setTimeout(() => setCopiedUrl(null), 1500);
        } catch {
            // ignore clipboard errors
        }
    };

    return (
        <div className="flex flex-col gap-2">
            {host ? (
                <SelectorSummaryCard host={host} tabId={tabId} />
            ) : (
                <div className="bg-slate-900/90 rounded-lg border border-slate-800 p-3 text-xs font-mono text-slate-400">
                    Open a supported AI chat tab to inspect or pick DOM selectors.
                </div>
            )}

            <div className="bg-slate-900/90 rounded-lg border border-slate-800 p-3 shadow-inner">
                <div className="flex items-center justify-between mb-2">
                    <span className="text-[10px] uppercase font-mono tracking-wider text-slate-400 font-semibold">
                        MCP Selector Bridge
                    </span>
                    <span
                        className={`text-[9px] font-mono px-1.5 py-0.5 rounded border ${
                            session
                                ? "text-emerald-400 bg-emerald-950/60 border-emerald-800/50"
                                : "text-slate-400 bg-slate-950 border-slate-800"
                        }`}
                    >
                        {session ? `TAB #${session.tabId} READY` : "PIN TAB TO ENABLE"}
                    </span>
                </div>

                <p className="text-[10px] text-slate-400 leading-relaxed mb-2">
                    AI tools can read sanitized tab HTML and push selector updates via MCP:
                </p>

                <div className="flex flex-col gap-1.5">
                    {[
                        { label: "GPT Auto API", url: apiMcpUrl },
                        { label: "MCP Gateway", url: gatewayMcpUrl },
                    ].map((item) => (
                        <div
                            key={item.label}
                            className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800/80 rounded px-2 py-1"
                        >
                            <div className="min-w-0">
                                <div className="text-[9px] font-mono text-slate-500 uppercase">
                                    {item.label}
                                </div>
                                <div className="text-[10px] font-mono text-cyan-400 truncate">
                                    {item.url}
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => copyUrl(item.url)}
                                className="shrink-0 text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 cursor-pointer"
                            >
                                {copiedUrl === item.url ? "Copied" : "Copy"}
                            </button>
                        </div>
                    ))}
                </div>
            </div>

            <button
                type="button"
                onClick={onDisableDevMode}
                className="w-full py-1 px-2 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[10px] font-mono text-slate-400 hover:text-slate-200 cursor-pointer"
            >
                Hide Developer Tab
            </button>
        </div>
    );
};
