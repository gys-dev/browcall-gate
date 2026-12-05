import { showOverlay, updateStatus } from "./common/dom";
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
            log("register sugeest")
            log("send event to background to register session")
            chrome.runtime.sendMessage({
                source: ConnectWindowEnum.NewSession,
                payload: {
                    tabId,
                    apiPort,
                    socketPort,

                }
            })
            app?.retrieveInternalTabSession()
            break;
        }
        default:

    }
}

function connect(connectProps: SessionPayload) {
    const { tabId, socketPort, apiPort } = connectProps;

    WSSingleton.setSingletonPort(socketPort);
    websocket = WSSingleton.getSocket();
    const handleOpen = (event?: Event) => {
        log("On connect event", event)
        app?.init()
        showOverlay(true)

        log("send event", websocket)
        websocket.send(JSON.stringify({
            type: CommuteEvent.Register,
            data: {
                tabId,
                host: appName,
                url: window.location.href,
                title: document.title,
            }
        }))

        chrome.storage.sync.set({ 'socketStatus': 'connected' })

        updateStatus(
            document.querySelector<HTMLElement>("#contentAppStatus"),
            apiPort,
            socketPort,
            'connected'
        )
    };

    if (websocket.readyState === WebSocket.OPEN) {
        handleOpen();
    } else {
        WSSingleton.onOpen(handleOpen);
    }

    WSSingleton.onClose((event) => {
        showOverlay(false)
        log("On connect close", event)
        // TODO: remove session from extension
    })


    WSSingleton.onMessage((event) => onMessageSessionReceive(event, {
        apiPort,
        socketPort,
        tabId
    }))

    WSSingleton.onError((event) => {
        log("On connect error", event)
    })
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
            // const { tabId, socketPort, apiPort } = event.payload;

            log("Connect window!!")
            connect(event.payload)

            break;
        }

        case ConnectWindowEnum.Disconnected: {
            log("disconnect requirement")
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

        default:
    }
});

