import { showOverlay, updateStatus, updateWorkspace } from "./common/dom";
import { ConnectState, Host, SessionPayload } from "./common/interface";
import { getApp, log } from "./common/utils";
import { WSSingleton } from "./common/ws-singleton";
import { ContentAppAbstract } from "./content/content.abstract";
import { GeminiContentApp } from "./content/gemini/gemini";
import { OpenAIContentApp } from "./content/openai";
import { PerplexityContentApp } from "./content/perplexity/index";
import { ClaudeContentApp } from "./content/claude";
import { CommuteEvent, ConnectWindowEnum, TabSession } from "interfaces";
import { getTabSession } from "./common/window-session";
import { flashMatchedElements, SelectorPickerOverlay } from "./content/selector-picker";
import { clearSummaryHistory, getContextRotationConfig, subscribeContextRotationConfig } from "./common/context-rotation";


/* -------------------- bootstrap (content-script safe) -------------------- */

log('Injecting AI content script');

const hostname = window.location.hostname;
const appName = getApp(hostname);
let websocket: WebSocket;

chrome.storage.sync.set({ 'socketStatus': 'disconnected' })

let app: ContentAppAbstract | null = null;
switch (appName) {
    case Host.PerplexityAI:
        app = new PerplexityContentApp();
        break;

    case Host.ChatGPT:
        log('ChatGPT content app not implemented yet');
        app = new OpenAIContentApp();
        break;

    case Host.Gemini:
        log('Gemini content app not implemented yet');
        app = new GeminiContentApp();
        break;

    case Host.Claude:
        log('Claude content app');
        app = new ClaudeContentApp();
        break;

    default:
        log('No matching content app for hostname:', hostname);
        break;
}

if (app) {
    void app.loadSelectors();
}

let pickerOverlay: SelectorPickerOverlay | null = null;

persistConnect();

/* -------------------- handle status event (content-script safe) -------------------- */

const onMessageSessionReceive = (eventMessage: MessageEvent, payload: Record<string, any>) => {
    log("onMessageReceive", eventMessage)
    const eventData = eventMessage.data;
    const event = JSON.parse(eventData);

    switch (event.type) {
        case CommuteEvent.RegisterResponse: {
            const { tabId, apiPort, socketPort } = payload;
            const assignedWorkspaceId =
                typeof event?.data?.workspaceId === 'string' && event.data.workspaceId.trim()
                    ? event.data.workspaceId.trim()
                    : undefined;
            const assignedProjectDir =
                typeof event?.data?.projectDir === 'string' && event.data.projectDir.trim()
                    ? event.data.projectDir.trim()
                    : undefined;
            log("register sugeest", { tabId, assignedWorkspaceId, assignedProjectDir })
            log("send event to background to register session")
            app?.setBoundWorkspaceId(assignedWorkspaceId, assignedProjectDir);
            updateWorkspace(assignedWorkspaceId, assignedProjectDir);
            chrome.runtime.sendMessage({
                source: ConnectWindowEnum.NewSession,
                payload: {
                    tabId,
                    apiPort,
                    socketPort,
                    ...(assignedWorkspaceId ? { workspaceId: assignedWorkspaceId } : {}),
                    ...(assignedProjectDir ? { projectDir: assignedProjectDir } : {}),
                }
            })
            app?.retrieveInternalTabSession()
            break;
        }
        default:

    }
}

const boundSockets = new WeakSet<WebSocket>();
let unsubscribeCustomPrompt: (() => void) | null = null;

function connect(connectProps: SessionPayload, options: { freshSession?: boolean } = {}) {
    const { tabId, socketPort, apiPort } = connectProps;
    const freshSession = Boolean(options.freshSession);

    if (WSSingleton.getPort() !== socketPort && WSSingleton.isConnected()) {
        WSSingleton.disconnect();
    }

    WSSingleton.setSingletonPort(socketPort);
    websocket = WSSingleton.getSocket();
    const currentSocket = websocket;

    const sendRegister = async () => {
        if (currentSocket.readyState !== WebSocket.OPEN) return;
        let customInitialPrompt = '';
        let switchId: string | undefined;
        let workspaceId: string | undefined;
        let projectDir: string | undefined;
        try {
            const cfg = await getContextRotationConfig(appName ?? undefined);
            customInitialPrompt = cfg.customInitialPrompt || '';
        } catch {
            // ignore config load errors
        }
        if (!freshSession) {
            try {
                const storedSession = await getTabSession();
                if (typeof storedSession?.workspaceId === 'string' && storedSession.workspaceId.trim()) {
                    workspaceId = storedSession.workspaceId.trim();
                }
                if (typeof storedSession?.projectDir === 'string' && storedSession.projectDir.trim()) {
                    projectDir = storedSession.projectDir.trim();
                }
            } catch {
                // ignore session lookup errors
            }
            try {
                const pending = (await chrome.runtime.sendMessage({
                    source: ConnectWindowEnum.GetPendingCompactReload,
                    payload: { tabId },
                })) as { switchId?: string } | null;
                if (pending?.switchId) {
                    switchId = pending.switchId;
                }
            } catch {
                // ignore pending reload lookup errors
            }
        }

        if (currentSocket.readyState !== WebSocket.OPEN) return;
        currentSocket.send(JSON.stringify({
            type: CommuteEvent.Register,
            data: {
                tabId,
                host: appName,
                url: window.location.href,
                title: document.title,
                customInitialPrompt,
                ...(workspaceId ? { workspaceId } : {}),
                ...(projectDir ? { projectDir } : {}),
                switchId,
                ...(freshSession && !switchId ? { freshSession: true } : {}),
            }
        }));
    };

    const handleOpen = (event?: Event) => {
        log("On connect event", event)
        showOverlay(true)

        log("send event", currentSocket)
        void sendRegister().finally(() => {
            app?.init();
        });

        chrome.storage.sync.set({ 'socketStatus': 'connected' })

        updateStatus(
            document.querySelector<HTMLElement>("#contentAppStatus"),
            apiPort,
            socketPort,
            'connected'
        )
    };

    if (currentSocket.readyState === WebSocket.OPEN) {
        handleOpen();
    }

    if (!boundSockets.has(currentSocket)) {
        boundSockets.add(currentSocket);

        if (currentSocket.readyState !== WebSocket.OPEN) {
            currentSocket.addEventListener('open', handleOpen);
        }

        currentSocket.addEventListener('close', (event) => {
            showOverlay(false)
            updateWorkspace(undefined)
            app?.abortActiveTasks();
            log("On connect close", event)
        });

        currentSocket.addEventListener('message', (event) => onMessageSessionReceive(event, {
            apiPort,
            socketPort,
            tabId,
        }));

        currentSocket.addEventListener('error', (event) => {
            log("On connect error", event)
        });
    }

    unsubscribeCustomPrompt?.();
    unsubscribeCustomPrompt = subscribeContextRotationConfig((cfg) => {
        if (currentSocket.readyState === WebSocket.OPEN) {
            currentSocket.send(JSON.stringify({
                type: CommuteEvent.Register,
                data: {
                    tabId,
                    customInitialPrompt: cfg.customInitialPrompt || '',
                }
            }));
        }
    }, appName ?? undefined);
}


async function persistConnect() {
    const session = await getTabSession()
    log("persist connect", session)

    if (session) {
        connect(session)
    }
}

chrome.runtime.onMessage.addListener((event, _sender, sendResponse) => {
    switch (event.source) {
        case ConnectWindowEnum.SetPorts: {
            log("Connect window!!")
            const targetTabId = event.payload?.tabId;
            app?.setBoundWorkspaceId(undefined);
            app?.abortActiveTasks()
            WSSingleton.disconnect()
            void (async () => {
                if (targetTabId) {
                    try {
                        await chrome.runtime.sendMessage({
                            source: ConnectWindowEnum.ClearPendingCompactReload,
                            payload: { tabId: targetTabId },
                        });
                    } catch {
                        // ignore cleanup errors
                    }
                    try {
                        await clearSummaryHistory(targetTabId);
                    } catch {
                        // ignore cleanup errors
                    }
                }
                connect(event.payload, { freshSession: true })
            })()

            break;
        }

        case ConnectWindowEnum.Disconnected: {
            log("disconnect requirement")
            const switchId =
                event.payload && typeof event.payload === 'object'
                    ? event.payload.switchId
                    : undefined;
            if (!switchId) {
                app?.setBoundWorkspaceId(undefined);
            }
            if (WSSingleton.isConnected()) {
                WSSingleton.send({
                    type: CommuteEvent.ContextReset,
                    data: {
                        clearQueue: true,
                        cancelHandoffs: true,
                        clearWorkspace: !switchId,
                        compactSummary: '',
                        contextReloaded: false,
                        switchId,
                    },
                });
            }
            app?.abortActiveTasks()
            showOverlay(false)
            updateStatus(
                document.querySelector<HTMLElement>("#contentAppStatus"),
                0,
                0,
                'disconnected'
            )
            WSSingleton.disconnect()


            break;

        }

        case ConnectWindowEnum.StartSelectorPicker: {
            if (appName) {
                if (!pickerOverlay) {
                    pickerOverlay = new SelectorPickerOverlay(appName, event.payload?.fieldKey);
                }
                void pickerOverlay.open(event.payload?.fieldKey);
                sendResponse({ ok: true });
            } else {
                sendResponse({ ok: false, error: 'Unsupported host' });
            }
            break;
        }

        case ConnectWindowEnum.StopSelectorPicker: {
            pickerOverlay?.close();
            pickerOverlay = null;
            sendResponse({ ok: true });
            break;
        }

        case ConnectWindowEnum.TestSelectors: {
            if (!app) {
                sendResponse({ ok: false, results: [] });
                break;
            }
            sendResponse({ ok: true, host: appName, results: app.testSelectors() });
            break;
        }

        case ConnectWindowEnum.HighlightSelector: {
            const count = event.payload?.selector
                ? flashMatchedElements(event.payload.selector)
                : 0;
            sendResponse({ ok: true, count });
            break;
        }

        case ConnectWindowEnum.ContextStatus: {
            if (!app) {
                sendResponse({ ok: false });
                break;
            }
            app.getContextStatus()
                .then((status) => sendResponse({ ok: true, ...status }))
                .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
            return true;
        }

        case ConnectWindowEnum.TriggerContextRotate: {
            if (!app) {
                sendResponse({ ok: false, error: 'Unsupported host' });
                break;
            }
            app.triggerManualContextRotate()
                .then((result) => sendResponse(result))
                .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
            return true;
        }

        case ConnectWindowEnum.TriggerManualSummary: {
            if (!app) {
                sendResponse({ ok: false, error: 'Unsupported host' });
                break;
            }
            app.triggerManualSummary(event.payload?.slot)
                .then((result) => sendResponse(result))
                .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
            return true;
        }

        default:
    }
});

