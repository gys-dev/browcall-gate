import React from "react";
import unsupportedImg from "../../assets/access-denied.png";

const SUPPORTED_HOSTS = [
    { name: "ChatGPT", domain: "chatgpt.com" },
    { name: "Claude", domain: "claude.ai" },
    { name: "Gemini", domain: "gemini.google.com" },
    { name: "Perplexity", domain: "perplexity.ai" },
];

export const UnsupportedPage: React.FC = () => {
    return (
        <div className="flex flex-col items-center text-center py-2 px-1">
            <div className="relative mb-3">
                <img
                    className="w-16 h-16 opacity-90 drop-shadow-md"
                    src={unsupportedImg}
                    alt="Unsupported Page"
                />
            </div>

            <h2 className="text-sm font-semibold text-slate-200 tracking-wide">
                DOMAIN NOT SUPPORTED
            </h2>

            <p className="mt-1 text-xs text-slate-400 max-w-[260px] leading-relaxed">
                Browcall operates as a bridge for supported AI chat interfaces.
            </p>

            <div className="mt-4 w-full">
                <span className="text-[10px] uppercase tracking-wider text-slate-500 font-mono font-medium block mb-2">
                    Supported Platforms
                </span>
                <div className="grid grid-cols-2 gap-1.5 w-full">
                    {SUPPORTED_HOSTS.map((item) => (
                        <div
                            key={item.domain}
                            className="flex flex-col items-start px-2 py-1.5 rounded bg-slate-900/90 border border-slate-800 text-left"
                        >
                            <span className="text-[11px] font-medium text-slate-200">
                                {item.name}
                            </span>
                            <span className="text-[9px] font-mono text-cyan-400/90">
                                {item.domain}
                            </span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};
