import { useEffect, useState } from "react";
import { useEventWindow } from "./useEventWindow"
import { ConnectWindowEnum } from "interfaces/src";
import { SessionPayload } from "../../common/interface";
import { log } from "../../common/utils";

export function useSession() {
    const [tabId, sendMessage] = useEventWindow()
    const [sessionInfo, setSession] = useState<SessionPayload | null>(null)

    useEffect(() => {
        if (typeof tabId !== 'number') {
            setSession(null)
            return
        }

        getSession()

        const handleMessage = (event: any) => {
            const sourceTabId = event?.payload?.tabId;
            if (sourceTabId !== tabId) {
                return
            }

            if (event.source === ConnectWindowEnum.Disconnected) {
                log("Disconnect")
                setSession(null)
            }

            if (
                event.source === ConnectWindowEnum.NewSession ||
                event.source === ConnectWindowEnum.UpdateSessionWorkspace
            ) {
                getSession()
            }
        }

        chrome.runtime.onMessage.addListener(handleMessage)
        return () => chrome.runtime.onMessage.removeListener(handleMessage)
    }, [tabId])

    const getSession = async () => {
        if (typeof sendMessage !== 'function') return;

        const session = (await sendMessage({
            source: ConnectWindowEnum.GetSession,
            payload: {
                tabId
            }
        })) as SessionPayload | null;

        if (session && (!session.workspaceId || !session.projectDir) && session.apiPort && typeof tabId === 'number') {
            try {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 800);
                const res = await fetch(`http://localhost:${session.apiPort}/v1/browser/tabs`, {
                    signal: controller.signal,
                });
                clearTimeout(timer);
                if (res.ok) {
                    const data = (await res.json()) as {
                        tabs?: Array<{ tabId?: number; workspaceId?: string; projectDir?: string }>;
                    };
                    const match = (data.tabs || []).find((t) => t.tabId === tabId);
                    const detectedWs = match?.workspaceId?.trim();
                    const detectedDir = match?.projectDir?.trim();
                    const wsChanged = Boolean(detectedWs && detectedWs !== session.workspaceId);
                    const dirChanged = Boolean(detectedDir && detectedDir !== session.projectDir);
                    if (wsChanged || dirChanged) {
                        if (detectedWs) session.workspaceId = detectedWs;
                        if (detectedDir) session.projectDir = detectedDir;
                        await sendMessage({
                            source: ConnectWindowEnum.UpdateSessionWorkspace,
                            payload: {
                                tabId,
                                workspaceId: session.workspaceId,
                                ...(session.projectDir ? { projectDir: session.projectDir } : {}),
                            },
                        });
                    }
                }
            } catch {
                // ignore if API server is offline
            }
        }

        setSession(session || null)
    }

    return [sessionInfo]
}