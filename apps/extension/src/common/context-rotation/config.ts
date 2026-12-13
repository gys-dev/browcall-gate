export type ContextSwitchMode = 'in_tab_new_chat' | 'new_chrome_tab';

export interface ContextRotationConfig {
    enabled: boolean;
    switchMode: ContextSwitchMode;
    closeOldTabOnSwitch: boolean;
    forceSwitchOnPopup: boolean;
    summaryIntervalTurns: number;
    summaryTargetChars: number;
    summaryTimeoutMs: number;
    reachTimeoutMs: number;
    customInitialPrompt: string;
}

export const CONTEXT_ROTATION_STORAGE_KEY = 'browcall.contextRotation.v1';

export const DEFAULT_CONTEXT_ROTATION_CONFIG: ContextRotationConfig = {
    enabled: true,
    switchMode: 'in_tab_new_chat',
    closeOldTabOnSwitch: false,
    forceSwitchOnPopup: true,
    summaryIntervalTurns: 5,
    summaryTargetChars: 2_500,
    summaryTimeoutMs: 45_000,
    reachTimeoutMs: 15_000,
    customInitialPrompt: '',
};

function getStorageArea(): chrome.storage.StorageArea | null {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        return chrome.storage.local;
    }
    return null;
}

function clampPositiveInt(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
}

export function normalizeContextRotationConfig(
    raw?: Partial<ContextRotationConfig> | null
): ContextRotationConfig {
    if (!raw || typeof raw !== 'object') {
        return { ...DEFAULT_CONTEXT_ROTATION_CONFIG };
    }

    return {
        enabled:
            typeof raw.enabled === 'boolean'
                ? raw.enabled
                : DEFAULT_CONTEXT_ROTATION_CONFIG.enabled,
        switchMode:
            raw.switchMode === 'new_chrome_tab' || raw.switchMode === 'in_tab_new_chat'
                ? raw.switchMode
                : DEFAULT_CONTEXT_ROTATION_CONFIG.switchMode,
        closeOldTabOnSwitch:
            typeof raw.closeOldTabOnSwitch === 'boolean'
                ? raw.closeOldTabOnSwitch
                : DEFAULT_CONTEXT_ROTATION_CONFIG.closeOldTabOnSwitch,
        forceSwitchOnPopup:
            typeof raw.forceSwitchOnPopup === 'boolean'
                ? raw.forceSwitchOnPopup
                : DEFAULT_CONTEXT_ROTATION_CONFIG.forceSwitchOnPopup,
        summaryIntervalTurns: clampPositiveInt(
            raw.summaryIntervalTurns,
            DEFAULT_CONTEXT_ROTATION_CONFIG.summaryIntervalTurns,
            1,
            100
        ),
        summaryTargetChars: clampPositiveInt(
            raw.summaryTargetChars,
            DEFAULT_CONTEXT_ROTATION_CONFIG.summaryTargetChars,
            500,
            12_000
        ),
        summaryTimeoutMs: clampPositiveInt(
            raw.summaryTimeoutMs,
            DEFAULT_CONTEXT_ROTATION_CONFIG.summaryTimeoutMs,
            5_000,
            180_000
        ),
        reachTimeoutMs: clampPositiveInt(
            raw.reachTimeoutMs,
            DEFAULT_CONTEXT_ROTATION_CONFIG.reachTimeoutMs,
            3_000,
            90_000
        ),
        customInitialPrompt:
            typeof raw.customInitialPrompt === 'string'
                ? raw.customInitialPrompt.slice(0, 8_000)
                : DEFAULT_CONTEXT_ROTATION_CONFIG.customInitialPrompt,
    };
}

export async function getContextRotationConfig(): Promise<ContextRotationConfig> {
    const storage = getStorageArea();
    if (!storage) return { ...DEFAULT_CONTEXT_ROTATION_CONFIG };
    const result = await storage.get(CONTEXT_ROTATION_STORAGE_KEY);
    return normalizeContextRotationConfig(
        result?.[CONTEXT_ROTATION_STORAGE_KEY] as Partial<ContextRotationConfig> | undefined
    );
}

export async function saveContextRotationConfig(
    next: Partial<ContextRotationConfig>
): Promise<ContextRotationConfig> {
    const current = await getContextRotationConfig();
    const normalized = normalizeContextRotationConfig({ ...current, ...next });
    const storage = getStorageArea();
    if (storage) {
        await storage.set({ [CONTEXT_ROTATION_STORAGE_KEY]: normalized });
    }
    return normalized;
}

export async function resetContextRotationConfig(): Promise<ContextRotationConfig> {
    const defaults = { ...DEFAULT_CONTEXT_ROTATION_CONFIG };
    const storage = getStorageArea();
    if (storage) {
        await storage.set({ [CONTEXT_ROTATION_STORAGE_KEY]: defaults });
    }
    return defaults;
}

export function subscribeContextRotationConfig(
    callback: (config: ContextRotationConfig) => void
): () => void {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
        return () => undefined;
    }

    const listener = (
        changes: { [key: string]: chrome.storage.StorageChange },
        areaName: string
    ) => {
        if (areaName !== 'local') return;
        const change = changes[CONTEXT_ROTATION_STORAGE_KEY];
        if (!change) return;
        callback(
            normalizeContextRotationConfig(
                change.newValue as Partial<ContextRotationConfig> | undefined
            )
        );
    };

    chrome.storage.onChanged.addListener(listener);
    return () => {
        chrome.storage.onChanged.removeListener(listener);
    };
}
