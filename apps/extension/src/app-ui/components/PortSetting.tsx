import React, { useState } from "react";

interface PortSettingsFormProps {
    onSubmit?: (socketPort: number, apiPort: number) => void;
}

export const PortSettingsForm: React.FC<PortSettingsFormProps> = ({
    onSubmit
}) => {
    const [socketPort, setSocketPort] = useState<string>("8765");
    const [apiPort, setApiPort] = useState<string>("8766");
    const [error, setError] = useState<string | null>(null);

    const isValidPort = (port: number) => !isNaN(port) && port >= 1 && port <= 65535;

    const handleSubmit = (e?: React.FormEvent) => {
        if (e) e.preventDefault();

        const parsedSocket = parseInt(socketPort.trim(), 10);
        const parsedApi = parseInt(apiPort.trim(), 10);

        if (!isValidPort(parsedSocket) || !isValidPort(parsedApi)) {
            setError("Ports must be integers between 1 and 65535");
            return;
        }

        setError(null);
        if (onSubmit) {
            onSubmit(parsedSocket, parsedApi);
        }
    };

    return (
        <form onSubmit={handleSubmit} className="bg-slate-900/90 rounded-lg border border-slate-800 p-3 my-2 shadow-inner">
            <div className="flex items-center justify-between mb-2.5">
                <span className="text-[10px] uppercase font-mono tracking-wider text-slate-400 font-semibold">
                    Connection Config
                </span>
                <span className="text-[9px] font-mono text-cyan-400 bg-cyan-950/60 border border-cyan-800/50 px-1.5 py-0.5 rounded">
                    STANDBY
                </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1">
                    <label htmlFor="socketPortInput" className="text-[10px] font-mono text-slate-400 uppercase tracking-tight">
                        Socket Port
                    </label>
                    <input
                        id="socketPortInput"
                        type="number"
                        min="1"
                        max="65535"
                        value={socketPort}
                        onChange={(e) => {
                            setSocketPort(e.target.value);
                            if (error) setError(null);
                        }}
                        placeholder="3000"
                        className="w-full bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs rounded px-2.5 py-1.5 focus:outline-none focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500 transition-colors"
                    />
                </div>

                <div className="flex flex-col gap-1">
                    <label htmlFor="apiPortInput" className="text-[10px] font-mono text-slate-400 uppercase tracking-tight">
                        API Port
                    </label>
                    <input
                        id="apiPortInput"
                        type="number"
                        min="1"
                        max="65535"
                        value={apiPort}
                        onChange={(e) => {
                            setApiPort(e.target.value);
                            if (error) setError(null);
                        }}
                        placeholder="3001"
                        className="w-full bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs rounded px-2.5 py-1.5 focus:outline-none focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500 transition-colors"
                    />
                </div>
            </div>

            {error && (
                <div className="mt-2 text-[10px] font-mono text-rose-400 bg-rose-950/40 border border-rose-900/50 px-2 py-1 rounded">
                    {error}
                </div>
            )}

            <button
                type="submit"
                className="w-full mt-3 py-1.5 px-3 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-mono text-xs font-bold tracking-wider uppercase transition-all duration-150 shadow-sm active:scale-[0.98] cursor-pointer"
            >
                Pin Tab
            </button>
        </form>
    );
};
