import { useEffect, useState } from "react";
import { Disconnect } from "./components/Disconnect";
import { PortSettingsForm } from "./components/PortSetting";
import { ConnectWindowEnum } from "interfaces";
import { useSession } from "./hooks/useSession";
import { useEventWindow } from "./hooks/useEventWindow";
import { UnsupportedPage } from "./components/UnsupportedPage";
import { DeveloperTab } from "./components/DeveloperTab";
import { SummaryHistoryPanel } from "./components/SummaryHistoryPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { Host } from "../common/interface";
import { getApp } from "../common/utils";
import {
  getDeveloperMode,
  setDeveloperMode,
  subscribeDeveloperMode,
} from "../common/developer-mode";

type PopupTab = "session" | "history" | "developer" | "settings";

export function App() {
  const [session] = useSession();
  const [tabId, sendMessage] = useEventWindow();
  const [activeHost, setActiveHost] = useState<Host | undefined>();
  const [isUnsupportPage, setUnsupportPage] = useState(false);
  const [developerMode, setDevModeState] = useState(false);
  const [activeTab, setActiveTab] = useState<PopupTab>("session");
  const [lastMainTab, setLastMainTab] = useState<Exclude<PopupTab, "settings">>("session");

  useEffect(() => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      try {
        const urlStr = tabs[0]?.url;
        if (!urlStr) {
          setActiveHost(undefined);
          setUnsupportPage(true);
          return;
        }
        const hostname = new URL(urlStr).hostname;
        const detected = getApp(hostname);
        setActiveHost(detected);
        setUnsupportPage(!detected);
      } catch {
        setActiveHost(undefined);
        setUnsupportPage(true);
      }
    });
  }, []);

  useEffect(() => {
    void getDeveloperMode().then((enabled) => setDevModeState(enabled));
    return subscribeDeveloperMode((enabled) => {
      setDevModeState(enabled);
      if (!enabled) {
        setActiveTab((prev) => (prev === "developer" ? "session" : prev));
      }
    });
  }, []);

  const openTab = (next: Exclude<PopupTab, "settings">) => {
    setLastMainTab(next);
    setActiveTab(next);
  };

  const toggleSettings = () => {
    if (activeTab === "settings") {
      setActiveTab(lastMainTab);
    } else {
      setActiveTab("settings");
    }
  };

  const toggleDeveloperMode = async () => {
    const next = !developerMode;
    setDevModeState(next);
    openTab(next ? "developer" : "session");
    await setDeveloperMode(next);
  };

  const handleSubmit = (socketPort: number, apiPort: number) => {
    if (!tabId) return;

    chrome.tabs.sendMessage(tabId as number, {
      source: ConnectWindowEnum.SetPorts,
      payload: {
        tabId,
        socketPort,
        apiPort,
      },
    });
  };

  const disconnect = () => {
    if (typeof sendMessage !== "function") return;
    sendMessage({ source: ConnectWindowEnum.Disconnect });
  };

  const statusDotClass = isUnsupportPage
    ? "bg-rose-400 shadow-[0_0_8px_rgba(244,63,94,0.6)]"
    : session
    ? "bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.6)]"
    : "bg-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.6)]";

  const statusBadgeClass = isUnsupportPage
    ? "bg-slate-900 border-slate-800 text-rose-400/80"
    : session
    ? "bg-emerald-950/60 border-emerald-800/50 text-emerald-400"
    : "bg-slate-900 border-slate-800 text-slate-400";

  const statusLabel = isUnsupportPage
    ? "INACTIVE"
    : session
    ? "CONNECTED"
    : "STANDBY";

  return (
    <div className="w-[380px] min-w-[380px] max-w-[380px] overflow-x-hidden bg-slate-950 border border-slate-800 text-slate-100 p-4 rounded-xl shadow-2xl">
      <div className="flex items-center justify-between pb-3 border-b border-slate-800/80 mb-3">
        <div className="flex items-center gap-2">
          <div className={`w-2.5 h-2.5 rounded-full ${statusDotClass}`}></div>
          <span className="font-mono text-sm font-bold tracking-wider text-slate-100">
            BROWCALL
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleSettings}
            title="Settings"
            aria-label="Open Settings"
            className={`p-1 rounded border cursor-pointer transition-colors ${
              activeTab === "settings"
                ? "bg-cyan-950/60 border-cyan-700/70 text-cyan-300"
                : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
            }`}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-3.5 h-3.5"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.42 1.09H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          <button
            type="button"
            onClick={toggleDeveloperMode}
            title={developerMode ? "Disable Developer Mode" : "Enable Developer Mode"}
            className={`text-[10px] font-mono px-1.5 py-0.5 rounded border cursor-pointer transition-colors ${
              developerMode
                ? "bg-cyan-950/60 border-cyan-700/70 text-cyan-300"
                : "bg-slate-900 border-slate-800 text-slate-500 hover:text-slate-300"
            }`}
          >
            &lt;/&gt;
          </button>
          <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${statusBadgeClass}`}>
            {statusLabel}
          </span>
        </div>
      </div>

      {activeTab !== "settings" && (
        <div className={`grid ${developerMode ? "grid-cols-3" : "grid-cols-2"} gap-1 bg-slate-900 p-1 rounded-lg border border-slate-800 mb-3`}>
          <button
            type="button"
            onClick={() => openTab("session")}
            className={`py-1 rounded text-[10px] font-mono uppercase tracking-wider cursor-pointer ${
              activeTab === "session"
                ? "bg-slate-800 text-slate-100 font-semibold"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Session
          </button>
          <button
            type="button"
            onClick={() => openTab("history")}
            className={`py-1 rounded text-[10px] font-mono uppercase tracking-wider cursor-pointer ${
              activeTab === "history"
                ? "bg-emerald-500/20 text-emerald-300 font-semibold"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            History
          </button>
          {developerMode && (
            <button
              type="button"
              onClick={() => openTab("developer")}
              className={`py-1 rounded text-[10px] font-mono uppercase tracking-wider cursor-pointer ${
                activeTab === "developer"
                  ? "bg-cyan-500/20 text-cyan-300 font-semibold"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Developer
            </button>
          )}
        </div>
      )}

      <div className="min-w-0 w-full">
        {activeTab === "settings" ? (
          <SettingsPanel
            activeHost={activeHost}
            tabId={typeof tabId === "number" ? tabId : undefined}
            session={session}
            onBack={() => setActiveTab(lastMainTab)}
          />
        ) : activeTab === "history" ? (
          <SummaryHistoryPanel
            compact
            host={activeHost}
            tabId={typeof tabId === "number" ? tabId : undefined}
            workspaceId={session?.workspaceId}
            apiPort={session?.apiPort}
          />
        ) : developerMode && activeTab === "developer" ? (
          <DeveloperTab
            host={activeHost}
            tabId={typeof tabId === "number" ? tabId : undefined}
            session={session}
            onDisableDevMode={toggleDeveloperMode}
          />
        ) : isUnsupportPage ? (
          <UnsupportedPage />
        ) : session ? (
          <Disconnect session={session} host={activeHost} onDisconnect={disconnect} />
        ) : (
          <PortSettingsForm onSubmit={handleSubmit} />
        )}
      </div>
    </div>
  );
}

export default App;
