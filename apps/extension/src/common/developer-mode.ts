export const DEVELOPER_MODE_STORAGE_KEY = 'browcall.developerMode';

function getStorageArea(): chrome.storage.StorageArea | null {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        return chrome.storage.local;
    }
    return null;
}

export async function getDeveloperMode(): Promise<boolean> {
    const storage = getStorageArea();
    if (!storage) return false;
    const res = await storage.get(DEVELOPER_MODE_STORAGE_KEY);
    return Boolean(res?.[DEVELOPER_MODE_STORAGE_KEY]);
}

export async function setDeveloperMode(enabled: boolean): Promise<boolean> {
    const storage = getStorageArea();
    if (storage) {
        await storage.set({ [DEVELOPER_MODE_STORAGE_KEY]: enabled });
    }
    return enabled;
}

export function subscribeDeveloperMode(callback: (enabled: boolean) => void): () => void {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
        return () => undefined;
    }

    const listener = (
        changes: { [key: string]: chrome.storage.StorageChange },
        areaName: string
    ) => {
        if (areaName !== 'local') return;
        const change = changes[DEVELOPER_MODE_STORAGE_KEY];
        if (!change) return;
        callback(Boolean(change.newValue));
    };

    chrome.storage.onChanged.addListener(listener);
    return () => {
        chrome.storage.onChanged.removeListener(listener);
    };
}
