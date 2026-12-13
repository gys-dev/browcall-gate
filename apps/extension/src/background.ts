import { ConnectWindowEnum, TabSession } from "interfaces";
import { log } from "./common/utils";
import { groupTabByApiPort, ungroupTab } from "./common/tab-group";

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

async function disconnectTabSession(tabId: number, closeTab = false) {
    const session = await ensureSession(tabId);
    if (!session) {
        log("No active session found for tabId:", tabId);
        return;
    }

    const { socketPort } = session;
    activeSession.delete(tabId);
    await chrome.storage.session.remove([
        getSessionStorageKey(tabId),
        getPendingReloadKey(tabId),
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
            payload: tabId,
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
            const { apiPort, tabId, socketPort } = event.payload || {};
            if (!apiPort || !socketPort || !tabId) {
                return;
            }

            const session: TabSession = {
                tabId,
                apiPort,
                socketPort,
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
            log("New session created:", sessionMessage);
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
                void disconnectTabSession(tabId, false);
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
                };
                activeSession.set(newTab.id, newSession);

                const pendingReload: PendingCompactReload = {
                    compactSummary,
                    systemPrompt,
                    switchId,
                    oldTabId,
                };

                await chrome.storage.session.set({
                    [getSessionStorageKey(newTab.id)]: newSession,
                    [getPendingReloadKey(newTab.id)]: pendingReload,
                });

                if (!sessionMessage.has(newSession.socketPort)) {
                    sessionMessage.set(newSession.socketPort, []);
                }

                await groupTabByApiPort(newTab.id, Number(newSession.apiPort));
                await chrome.tabs.update(newTab.id, { url: targetUrl });
                await disconnectTabSession(oldTabId, Boolean(closeOldTab));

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
