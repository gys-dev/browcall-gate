import { Host } from '../interface';

export type ContextSwitchMode = 'in_tab_new_chat' | 'new_chrome_tab';
export type HistoryScopeMode = 'workspace' | 'tab';

export interface ContextRotationConfig {
    enabled: boolean;
    switchMode: ContextSwitchMode;
    closeOldTabOnSwitch: boolean;
    forceSwitchOnPopup: boolean;
    noTruncateHistory: boolean;
    defaultHistoryScope: HistoryScopeMode;
    clearHistoryOnDisconnect: boolean;
    summaryIntervalTurns: number;
    summaryTargetChars: number;
    projectInfoMaxChars: number;
    currentTaskMaxChars: number;
    maxReloadHistoryChars: number;
    maxReloadSystemChars: number;
    summaryTimeoutMs: number;
    reachTimeoutMs: number;
    customInitialPrompt: string;
}

export interface MultiProviderContextRotationStore {
    defaults: ContextRotationConfig;
    providers: Partial<Record<Host, Partial<ContextRotationConfig>>>;
}

export const CONTEXT_ROTATION_STORAGE_KEY = 'browcall.contextRotation.v1';

const SUPPORTED_HOSTS: Host[] = [
    Host.ChatGPT,
    Host.Claude,
    Host.Gemini,
    Host.PerplexityAI,
];

export const DEFAULT_CONTEXT_ROTATION_CONFIG: ContextRotationConfig = {
    enabled: true,
    switchMode: 'in_tab_new_chat',
    closeOldTabOnSwitch: false,
    forceSwitchOnPopup: true,
    noTruncateHistory: true,
    defaultHistoryScope: 'workspace',
    clearHistoryOnDisconnect: true,
    summaryIntervalTurns: 3,
    summaryTargetChars: 2_000,
    projectInfoMaxChars: 1_500,
    currentTaskMaxChars: 2_000,
    maxReloadHistoryChars: 3_800,
    maxReloadSystemChars: 1_200,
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

function isSupportedHost(value: string): value is Host {
    return SUPPORTED_HOSTS.includes(value as Host);
}

export function normalizeContextRotationConfig(
    raw?: Partial<ContextRotationConfig> | null,
    fallback: ContextRotationConfig = DEFAULT_CONTEXT_ROTATION_CONFIG
): ContextRotationConfig {
    if (!raw || typeof raw !== 'object') {
        return { ...fallback };
    }

    return {
        enabled:
            typeof raw.enabled === 'boolean'
                ? raw.enabled
                : fallback.enabled,
        switchMode:
            raw.switchMode === 'new_chrome_tab' || raw.switchMode === 'in_tab_new_chat'
                ? raw.switchMode
                : fallback.switchMode,
        closeOldTabOnSwitch:
            typeof raw.closeOldTabOnSwitch === 'boolean'
                ? raw.closeOldTabOnSwitch
                : fallback.closeOldTabOnSwitch,
        forceSwitchOnPopup:
            typeof raw.forceSwitchOnPopup === 'boolean'
                ? raw.forceSwitchOnPopup
                : fallback.forceSwitchOnPopup,
        noTruncateHistory:
            typeof raw.noTruncateHistory === 'boolean'
                ? raw.noTruncateHistory
                : fallback.noTruncateHistory,
        defaultHistoryScope:
            raw.defaultHistoryScope === 'tab' || raw.defaultHistoryScope === 'workspace'
                ? raw.defaultHistoryScope
                : fallback.defaultHistoryScope,
        clearHistoryOnDisconnect:
            typeof raw.clearHistoryOnDisconnect === 'boolean'
                ? raw.clearHistoryOnDisconnect
                : fallback.clearHistoryOnDisconnect,
        summaryIntervalTurns: clampPositiveInt(
            raw.summaryIntervalTurns,
            fallback.summaryIntervalTurns,
            1,
            100
        ),
        summaryTargetChars: clampPositiveInt(
            raw.summaryTargetChars,
            fallback.summaryTargetChars,
            500,
            12_000
        ),
        projectInfoMaxChars: clampPositiveInt(
            raw.projectInfoMaxChars,
            fallback.projectInfoMaxChars,
            400,
            3_500
        ),
        currentTaskMaxChars: clampPositiveInt(
            raw.currentTaskMaxChars,
            fallback.currentTaskMaxChars,
            400,
            4_500
        ),
        maxReloadHistoryChars: clampPositiveInt(
            raw.maxReloadHistoryChars,
            fallback.maxReloadHistoryChars,
            1_000,
            7_000
        ),
        maxReloadSystemChars: clampPositiveInt(
            raw.maxReloadSystemChars,
            fallback.maxReloadSystemChars,
            0,
            3_000
        ),
        summaryTimeoutMs: clampPositiveInt(
            raw.summaryTimeoutMs,
            fallback.summaryTimeoutMs,
            5_000,
            180_000
        ),
        reachTimeoutMs: clampPositiveInt(
            raw.reachTimeoutMs,
            fallback.reachTimeoutMs,
            3_000,
            90_000
        ),
        customInitialPrompt:
            typeof raw.customInitialPrompt === 'string'
                ? raw.customInitialPrompt.slice(0, 4_000)
                : fallback.customInitialPrompt,
    };
}

function normalizePartialOverride(
    raw: Partial<ContextRotationConfig> | undefined,
    defaults: ContextRotationConfig
): Partial<ContextRotationConfig> {
    if (!raw || typeof raw !== 'object') return {};
    const normalizedFull = normalizeContextRotationConfig(raw, defaults);
    const out: Partial<ContextRotationConfig> = {};
    const keys = Object.keys(raw) as Array<keyof ContextRotationConfig>;
    for (const key of keys) {
        if (raw[key] !== undefined && key in normalizedFull) {
            (out as Record<string, unknown>)[key] = normalizedFull[key];
        }
    }
    return out;
}

export function normalizeMultiProviderStore(raw: unknown): MultiProviderContextRotationStore {
    if (!raw || typeof raw !== 'object') {
        return {
            defaults: { ...DEFAULT_CONTEXT_ROTATION_CONFIG },
            providers: {},
        };
    }

    const obj = raw as Record<string, unknown>;
    const isMultiStore =
        obj.defaults && typeof obj.defaults === 'object' && !Array.isArray(obj.defaults);

    if (!isMultiStore) {
        // Legacy flat ContextRotationConfig migration
        const migratedDefaults = normalizeContextRotationConfig(
            obj as Partial<ContextRotationConfig>
        );
        return {
            defaults: migratedDefaults,
            providers: {},
        };
    }

    const defaults = normalizeContextRotationConfig(
        obj.defaults as Partial<ContextRotationConfig>
    );
    const providers: Partial<Record<Host, Partial<ContextRotationConfig>>> = {};
    if (obj.providers && typeof obj.providers === 'object') {
        for (const [hostKey, override] of Object.entries(
            obj.providers as Record<string, unknown>
        )) {
            if (!isSupportedHost(hostKey)) continue;
            if (!override || typeof override !== 'object') continue;
            const normalizedOverride = normalizePartialOverride(
                override as Partial<ContextRotationConfig>,
                defaults
            );
            if (Object.keys(normalizedOverride).length > 0) {
                providers[hostKey] = normalizedOverride;
            }
        }
    }

    return { defaults, providers };
}

export function resolveProviderContextRotationConfig(
    store: MultiProviderContextRotationStore,
    host?: Host
): ContextRotationConfig {
    if (!host || !store.providers[host]) {
        return { ...store.defaults };
    }
    return normalizeContextRotationConfig(store.providers[host], store.defaults);
}

export async function getAllProviderContextRotationConfigs(): Promise<MultiProviderContextRotationStore> {
    const storage = getStorageArea();
    if (!storage) {
        return {
            defaults: { ...DEFAULT_CONTEXT_ROTATION_CONFIG },
            providers: {},
        };
    }
    const result = await storage.get(CONTEXT_ROTATION_STORAGE_KEY);
    return normalizeMultiProviderStore(result?.[CONTEXT_ROTATION_STORAGE_KEY]);
}

export async function getContextRotationConfig(host?: Host): Promise<ContextRotationConfig> {
    const store = await getAllProviderContextRotationConfigs();
    return resolveProviderContextRotationConfig(store, host);
}

export async function saveContextRotationConfig(
    next: Partial<ContextRotationConfig>,
    host?: Host
): Promise<ContextRotationConfig> {
    const store = await getAllProviderContextRotationConfigs();
    let updatedStore: MultiProviderContextRotationStore;

    if (host && isSupportedHost(host)) {
        const mergedOverride = normalizePartialOverride(
            { ...(store.providers[host] || {}), ...next },
            store.defaults
        );
        updatedStore = {
            defaults: store.defaults,
            providers: {
                ...store.providers,
                [host]: mergedOverride,
            },
        };
    } else {
        updatedStore = {
            defaults: normalizeContextRotationConfig({ ...store.defaults, ...next }),
            providers: store.providers,
        };
    }

    const storage = getStorageArea();
    if (storage) {
        await storage.set({ [CONTEXT_ROTATION_STORAGE_KEY]: updatedStore });
    }
    return resolveProviderContextRotationConfig(updatedStore, host);
}

export async function resetContextRotationConfig(host?: Host): Promise<ContextRotationConfig> {
    const store = await getAllProviderContextRotationConfigs();
    let updatedStore: MultiProviderContextRotationStore;

    if (host && isSupportedHost(host)) {
        const nextProviders = { ...store.providers };
        delete nextProviders[host];
        updatedStore = {
            defaults: store.defaults,
            providers: nextProviders,
        };
    } else {
        updatedStore = {
            defaults: { ...DEFAULT_CONTEXT_ROTATION_CONFIG },
            providers: {},
        };
    }

    const storage = getStorageArea();
    if (storage) {
        await storage.set({ [CONTEXT_ROTATION_STORAGE_KEY]: updatedStore });
    }
    return resolveProviderContextRotationConfig(updatedStore, host);
}

export function subscribeContextRotationConfig(
    callback: (config: ContextRotationConfig) => void,
    host?: Host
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
        const store = normalizeMultiProviderStore(change.newValue);
        callback(resolveProviderContextRotationConfig(store, host));
    };

    chrome.storage.onChanged.addListener(listener);
    return () => {
        chrome.storage.onChanged.removeListener(listener);
    };
}
