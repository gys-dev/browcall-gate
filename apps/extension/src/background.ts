import { ConnectWindowEnum, TabSession } from "interfaces";
import { log } from "./common/utils";
import { groupTabByApiPort, ungroupTab } from "./common/tab-group";
import {
    clearSummaryHistory,
    getContextRotationConfig,
    migrateTabSummaryHistory,
    promoteTabHistoryToWorkspace,
    setTabHistoryScopeOverride,
} from "./common/context-rotation";

export interface PendingCompactReload {
    compactSummary: string;
    systemPrompt?: string;
    switchId?: string;
    oldTabId?: number;
    pendingTask?: unknown;
}

// tab -> session
const activeSession = new Map<number, TabSession>();
// socketPort -> array of messages { uuid, tabId } attached for session
const sessionMessage = new Map<number, { uuid: string, tabId: number }[]>();
const SESSION_STORAGE_PREFIX = "active-session:";
const PENDING_RELOAD_PREFIX = "pending-compact-reload:";

function getSessionStorageKey(tabId: number) {
    return `${SESSION_STORAGE_PREFIX}${tabId}`;
}

function getPendingReloadKey(tabId: number) {
    return `${PENDING_RELOAD_PREFIX}${tabId}`;
}

async function getStoredSession(tabId: number) {
    const key = getSessionStorageKey(tabId);
    const stored = await chrome.storage.session.get(key);
    return stored[key] as TabSession | undefined;
}

async function ensureSession(tabId: number): Promise<TabSession | undefined> {
    const existing = activeSession.get(tabId);
    if (existing) return existing;
    const stored = await getStoredSession(tabId);
    if (stored) {
        activeSession.set(tabId, stored);
    }
    return stored;
}

async function disconnectTabSession(tabId: number, closeTab = false, clearHistory = false) {
    const session = await ensureSession(tabId);
    const pendingReloadKey = getPendingReloadKey(tabId);
    let pendingSwitchId: string | undefined;
    try {
        const storedPending = await chrome.storage.session.get(pendingReloadKey);
        pendingSwitchId = (storedPending?.[pendingReloadKey] as PendingCompactReload | undefined)?.switchId;
    } catch {
        // ignore storage lookup errors
    }

    if (clearHistory) {
        try {
            const cfg = await getContextRotationConfig();
            if (cfg.clearHistoryOnDisconnect) {
                await clearSummaryHistory(tabId);
                if (session?.workspaceId) {
                    const otherTabUsesSameWorkspace = Array.from(activeSession.values()).some(
                        (s) => s.tabId !== tabId && s.workspaceId === session.workspaceId
                    );
                    if (!otherTabUsesSameWorkspace) {
                        await clearSummaryHistory(undefined, session.workspaceId, 'workspace');
                    }
                }
            }
            if (!pendingSwitchId) {
                await setTabHistoryScopeOverride(tabId, 'default');
            }
        } catch (err) {
            log("Failed to clear summary history on disconnect:", err);
        }
    }

    if (!session) {
        await chrome.storage.session.remove(pendingReloadKey);
        log("No active session found for tabId:", tabId);
        return;
    }

    const { socketPort } = session;
    activeSession.delete(tabId);
    await chrome.storage.session.remove([
        getSessionStorageKey(tabId),
        pendingReloadKey,
    ]);

    const hasOtherTabForPort = Array.from(activeSession.values()).some(s => s.socketPort === socketPort);
    if (!hasOtherTabForPort) {
        sessionMessage.delete(socketPort);
    } else {
        const messages = sessionMessage.get(socketPort);
        if (messages) {
            const remaining = messages.filter(m => m.tabId !== tabId);
            sessionMessage.set(socketPort, remaining);
        }
    }

    await ungroupTab(tabId);
    try {
        await chrome.runtime.sendMessage({ payload: { tabId }, source: ConnectWindowEnum.Disconnected });
    } catch {
        // popup may be closed
    }
    try {
        await chrome.tabs.sendMessage(tabId, {
            payload: { tabId, switchId: pendingSwitchId },
            source: ConnectWindowEnum.Disconnected
        });
    } catch {
        // tab may already be navigating/closed
    }

    if (closeTab) {
        try {
            await chrome.tabs.remove(tabId);
        } catch (err) {
            log("Failed to close old tab:", tabId, err);
        }
    }
}

chrome.runtime.onMessage.addListener((event, sender, callback) => {
    log('background.ts onMessage', event, sender, callback);
    switch (event.source) {
        case ConnectWindowEnum.NewSession: {
            const { apiPort, tabId, socketPort, workspaceId, projectDir } = event.payload || {};
            if (!apiPort || !socketPort || !tabId) {
                return;
            }

            const normalizedWorkspaceId =
                typeof workspaceId === 'string' && workspaceId.trim()
                    ? workspaceId.trim()
                    : undefined;
            const normalizedProjectDir =
                typeof projectDir === 'string' && projectDir.trim()
                    ? projectDir.trim()
                    : undefined;
            const session: TabSession = {
                tabId,
                apiPort,
                socketPort,
                ...(normalizedWorkspaceId ? { workspaceId: normalizedWorkspaceId } : {}),
                ...(normalizedProjectDir ? { projectDir: normalizedProjectDir } : {}),
            };
            activeSession.set(tabId, session);
            chrome.storage.session.set({
                [getSessionStorageKey(tabId)]: session
            });
            const existingMessages = sessionMessage.get(socketPort);
            if (!existingMessages) {
                sessionMessage.set(socketPort, []);
            } else {
                sessionMessage.set(socketPort, existingMessages.filter((m) => m.tabId !== tabId));
            }

            void groupTabByApiPort(tabId, Number(apiPort));
            if (normalizedWorkspaceId) {
                void promoteTabHistoryToWorkspace(tabId, normalizedWorkspaceId);
            }
            log("New session created:", sessionMessage);
            break;
        }
        case ConnectWindowEnum.UpdateSessionWorkspace: {
            const tabId = event.payload?.tabId || sender.tab?.id;
            if (!tabId) break;
            const rawWs = event.payload?.workspaceId;
            const workspaceId = typeof rawWs === 'string' && rawWs.trim() ? rawWs.trim() : undefined;
            const rawProjectDir = event.payload?.projectDir;
            const projectDir =
                typeof rawProjectDir === 'string' && rawProjectDir.trim()
                    ? rawProjectDir.trim()
                    : undefined;
            void ensureSession(tabId).then(async (session) => {
                if (!session) return;
                const updated: TabSession = {
                    ...session,
                    workspaceId,
                    ...(projectDir !== undefined ? { projectDir } : {}),
                };
                activeSession.set(tabId, updated);
                await chrome.storage.session.set({
                    [getSessionStorageKey(tabId)]: updated,
                });
                if (workspaceId) {
                    await promoteTabHistoryToWorkspace(tabId, workspaceId);
                }
                try {
                    await chrome.runtime.sendMessage({
                        source: ConnectWindowEnum.UpdateSessionWorkspace,
                        payload: { tabId, workspaceId, projectDir: updated.projectDir },
                    });
                } catch {
                    // popup may be closed
                }
            });
            break;
        }
        case ConnectWindowEnum.GetSession: {
            const { tabId } = event.payload || {};
            const session = activeSession.get(tabId);
            if (session) {
                callback(session);
                break;
            }

            getStoredSession(tabId).then((storedSession) => {
                if (storedSession) {
                    activeSession.set(tabId, storedSession);
                }
                callback(storedSession || null);
            });
            return true;
        }
        case ConnectWindowEnum.Disconnect: {
            const tabId = event.payload?.tabId || sender.tab?.id;
            if (tabId) {
                void disconnectTabSession(tabId, false, true);
            }
            break;
        }
        case ConnectWindowEnum.GetTabId: {
            callback(sender.tab?.id);
            break;
        }

        case ConnectWindowEnum.SetPendingCompactReload: {
            const tabId = sender.tab?.id || event.payload?.tabId;
            if (!tabId) {
                callback({ ok: false });
                break;
            }
            const data: PendingCompactReload = event.payload?.data;
            chrome.storage.session.set({
                [getPendingReloadKey(tabId)]: data,
            }).then(() => callback({ ok: true }));
            return true;
        }

        case ConnectWindowEnum.GetPendingCompactReload: {
            const tabId = sender.tab?.id || event.payload?.tabId;
            if (!tabId) {
                callback(null);
                break;
            }
            const key = getPendingReloadKey(tabId);
            chrome.storage.session.get(key).then((res) => {
                callback((res?.[key] as PendingCompactReload | undefined) || null);
            });
            return true;
        }

        case ConnectWindowEnum.ClearPendingCompactReload: {
            const tabId = sender.tab?.id || event.payload?.tabId;
            if (!tabId) {
                callback({ ok: false });
                break;
            }
            chrome.storage.session.remove(getPendingReloadKey(tabId)).then(() => callback({ ok: true }));
            return true;
        }

        case ConnectWindowEnum.SwitchToNewChatTab: {
            const oldTabId = sender.tab?.id || event.payload?.tabId;
            const {
                compactSummary = '',
                systemPrompt,
                switchId,
                closeOldTab = false,
                targetUrl = 'https://chatgpt.com/',
            } = event.payload || {};

            const performSwitch = async () => {
                const oldSession = oldTabId ? await ensureSession(oldTabId) : undefined;
                if (!oldTabId || !oldSession) {
                    return { ok: false, error: 'No active session for tab' };
                }

                const oldTab = await chrome.tabs.get(oldTabId);
                const newTab = await chrome.tabs.create({
                    url: 'about:blank',
                    active: true,
                    windowId: oldTab.windowId,
                    index: typeof oldTab.index === 'number' ? oldTab.index + 1 : undefined,
                });

                if (!newTab.id) {
                    return { ok: false, error: 'Failed to create new ChatGPT tab' };
                }

                const newSession: TabSession = {
                    tabId: newTab.id,
                    apiPort: oldSession.apiPort,
                    socketPort: oldSession.socketPort,
                    ...(oldSession.workspaceId ? { workspaceId: oldSession.workspaceId } : {}),
                    ...(oldSession.projectDir ? { projectDir: oldSession.projectDir } : {}),
                };
                activeSession.set(newTab.id, newSession);

                const pendingReload: PendingCompactReload = {
                    compactSummary,
                    systemPrompt,
                    switchId,
                    oldTabId,
                };

                await migrateTabSummaryHistory(oldTabId, newTab.id);

                await chrome.storage.session.set({
                    [getSessionStorageKey(newTab.id)]: newSession,
                    [getPendingReloadKey(newTab.id)]: pendingReload,
                });

                if (!sessionMessage.has(newSession.socketPort)) {
                    sessionMessage.set(newSession.socketPort, []);
                }

                await groupTabByApiPort(newTab.id, Number(newSession.apiPort));
                await chrome.tabs.update(newTab.id, { url: targetUrl });
                await disconnectTabSession(oldTabId, Boolean(closeOldTab), true);

                return { ok: true, newTabId: newTab.id };
            };

            performSwitch()
                .then((res) => callback(res))
                .catch((err) => callback({ ok: false, error: err instanceof Error ? err.message : String(err) }));
            return true;
        }

        case ConnectWindowEnum.ContextStatus:
        case ConnectWindowEnum.TriggerContextRotate:
        case ConnectWindowEnum.TriggerManualSummary: {
            const tabId = event.payload?.tabId;
            if (!tabId) {
                callback({ ok: false, error: 'Missing tabId' });
                break;
            }
            chrome.tabs.sendMessage(tabId, {
                source: event.source,
                payload: event.payload,
            }).then((resp) => callback(resp))
                .catch((err) => callback({ ok: false, error: err instanceof Error ? err.message : String(err) }));
            return true;
        }

        case ConnectWindowEnum.PollingSession: {
            const tabId = sender.tab?.id || event.payload?.tabId;
            ensureSession(tabId || 0).then((session) => {
                const socketPort = session?.socketPort || event.payload?.socketPort;
                if (!socketPort) {
                    log("No active session or socketPort found for tabId:", tabId);
                    callback(false);
                    return;
                }

                log("Polling session for tabId", tabId, "with socketPort", socketPort);
                const messageTabs = sessionMessage.get(socketPort);
                if (!messageTabs) {
                    callback(true);
                    return;
                }

                const isOccupied = messageTabs.some(tab => tab.tabId == tabId);
                callback(!isOccupied);
            });
            return true;
        }

        case ConnectWindowEnum.Occupied: {
            const tabId = sender.tab?.id || event.payload?.tabId;
            ensureSession(tabId || 0).then((session) => {
                const socketPort = session?.socketPort || event.payload?.socketPort;

                if (!socketPort || !tabId) {
                    log("No active session, socketPort, or tabId found:", { tabId, socketPort });
                    return;
                }

                const { uuid } = event.payload || {};
                let messages = sessionMessage.get(socketPort);
                if (!messages) {
                    messages = [{ uuid, tabId }];
                    sessionMessage.set(socketPort, messages);
                }

                const existingIndex = messages.findIndex(m => m.uuid === uuid && m.tabId === tabId);
                if (existingIndex === -1) {
                    messages.push({ uuid, tabId });
                }

                log("Tab", tabId, "is now occupied with socketPort", socketPort, "message:", uuid);
            });
            break;
        }

        case ConnectWindowEnum.Available: {
            const tabId = sender.tab?.id || event.payload?.tabId;
            ensureSession(tabId || 0).then((session) => {
                const socketPort = session?.socketPort || event.payload?.socketPort;

                if (!socketPort || !tabId) {
                    log("No active session, socketPort, or tabId found:", { tabId, socketPort });
                    return;
                }

                const { uuid, messageId } = event.payload || {};
                const msgUuid = uuid || messageId;
                const messages = sessionMessage.get(socketPort);

                if (messages) {
                    for (let i = messages.length - 1; i >= 0; i--) {
                        if (msgUuid) {
                            if (messages[i].tabId === tabId && (!messages[i].uuid || messages[i].uuid === msgUuid)) {
                                messages.splice(i, 1);
                            }
                        } else if (messages[i].tabId === tabId) {
                            messages.splice(i, 1);
                        }
                    }
                }

                log("Tab", tabId, "is now available with socketPort", socketPort);
            });
            break;
        }
        default:
            log("Unknown message source:", event.source);
    }
});

chrome.tabs?.onRemoved?.addListener((tabId) => {
    void disconnectTabSession(tabId, false, true);
});
