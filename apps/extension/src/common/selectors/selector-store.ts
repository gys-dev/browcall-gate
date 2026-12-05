import { Host } from '../interface';
import {
    areSelectorValuesEqual,
    cloneSelectorValue,
    DEFAULT_SELECTORS,
    normalizeSelectorList,
} from './defaults';
import {
    ProviderSelectorMap,
    SelectorOverridesByHost,
    SelectorValue,
} from './types';

export const SELECTOR_STORAGE_KEY = 'browcall.selectorOverrides.v1';

const VALID_HOSTS = new Set<string>(Object.values(Host));

/**
 * Validate a single CSS selector string using the browser's DOM selector engine.
 */
export function validateCssSelector(selector: string): { valid: boolean; error?: string } {
    const trimmed = selector.trim();
    if (!trimmed) {
        return { valid: false, error: 'Selector cannot be empty' };
    }
    if (typeof document === 'undefined') {
        return { valid: true };
    }
    try {
        document.createDocumentFragment().querySelector(trimmed);
        return { valid: true };
    } catch (err) {
        return {
            valid: false,
            error: err instanceof Error ? err.message : 'Invalid CSS selector syntax',
        };
    }
}

/**
 * Validate a single selector string or ordered fallback array.
 */
export function validateSelectorValue(value: SelectorValue): { valid: boolean; error?: string } {
    const list = normalizeSelectorList(value);
    if (list.length === 0) {
        return { valid: false, error: 'At least one CSS selector is required' };
    }
    for (const item of list) {
        const result = validateCssSelector(item);
        if (!result.valid) {
            return { valid: false, error: `"${item}": ${result.error}` };
        }
    }
    return { valid: true };
}

function getStorageArea(): chrome.storage.StorageArea | null {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        return chrome.storage.local;
    }
    return null;
}

function sanitizeSelectorValue(raw: unknown): SelectorValue | null {
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        return trimmed ? trimmed : null;
    }
    if (Array.isArray(raw)) {
        const items = raw
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean);
        return items.length > 0 ? items : null;
    }
    return null;
}

export function resolveHostSelectors(
    host: Host,
    overrides?: SelectorOverridesByHost
): ProviderSelectorMap {
    const defaults = DEFAULT_SELECTORS[host] || {};
    const hostOverrides = overrides?.[host] || {};
    const resolved: ProviderSelectorMap = {};

    for (const [key, val] of Object.entries(defaults)) {
        resolved[key] = cloneSelectorValue(val);
    }
    for (const [key, val] of Object.entries(hostOverrides)) {
        const sanitized = sanitizeSelectorValue(val);
        if (sanitized !== null) {
            resolved[key] = cloneSelectorValue(sanitized);
        }
    }
    return resolved;
}

export async function getSelectorOverrides(): Promise<SelectorOverridesByHost> {
    const storage = getStorageArea();
    if (!storage) return {};

    const result = await storage.get(SELECTOR_STORAGE_KEY);
    const raw = result?.[SELECTOR_STORAGE_KEY];
    if (!raw || typeof raw !== 'object') {
        return {};
    }
    return raw as SelectorOverridesByHost;
}

export async function getResolvedSelectors(host: Host): Promise<ProviderSelectorMap> {
    const overrides = await getSelectorOverrides();
    return resolveHostSelectors(host, overrides);
}

/**
 * Persist overrides for a single provider, pruning keys that match built-in defaults.
 */
export async function saveProviderSelectors(
    host: Host,
    nextSelectors: ProviderSelectorMap
): Promise<ProviderSelectorMap> {
    const storage = getStorageArea();
    const defaults = DEFAULT_SELECTORS[host] || {};
    const overrides = await getSelectorOverrides();

    const diff: ProviderSelectorMap = {};
    for (const [key, rawVal] of Object.entries(nextSelectors)) {
        const sanitized = sanitizeSelectorValue(rawVal);
        if (sanitized === null) continue;
        if (!areSelectorValuesEqual(sanitized, defaults[key])) {
            diff[key] = cloneSelectorValue(sanitized);
        }
    }

    const updatedOverrides: SelectorOverridesByHost = { ...overrides };
    if (Object.keys(diff).length > 0) {
        updatedOverrides[host] = diff;
    } else {
        delete updatedOverrides[host];
    }

    if (storage) {
        await storage.set({ [SELECTOR_STORAGE_KEY]: updatedOverrides });
    }

    return resolveHostSelectors(host, updatedOverrides);
}

export async function updateSingleSelector(
    host: Host,
    key: string,
    value: SelectorValue
): Promise<ProviderSelectorMap> {
    const validation = validateSelectorValue(value);
    if (!validation.valid) {
        throw new Error(validation.error || 'Invalid selector');
    }
    const current = await getResolvedSelectors(host);
    return saveProviderSelectors(host, {
        ...current,
        [key]: value,
    });
}

export async function resetProviderSelectors(host: Host): Promise<ProviderSelectorMap> {
    return saveProviderSelectors(host, DEFAULT_SELECTORS[host] || {});
}

export async function resetSelectorField(
    host: Host,
    key: string
): Promise<ProviderSelectorMap> {
    const current = await getResolvedSelectors(host);
    const defaultValue = DEFAULT_SELECTORS[host]?.[key];
    if (defaultValue === undefined) {
        const copy = { ...current };
        delete copy[key];
        return saveProviderSelectors(host, copy);
    }
    return saveProviderSelectors(host, {
        ...current,
        [key]: cloneSelectorValue(defaultValue),
    });
}

export async function exportAllOverrides(): Promise<string> {
    const overrides = await getSelectorOverrides();
    return JSON.stringify(
        {
            version: 1,
            overrides,
        },
        null,
        2
    );
}

/**
 * Parse, validate, and persist imported selector overrides JSON.
 * Accepts either `{ version: 1, overrides: { ... } }` or a direct `{ [host]: { ... } }` map.
 */
export async function importOverrides(jsonText: string): Promise<SelectorOverridesByHost> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(jsonText);
    } catch {
        throw new Error('Invalid JSON syntax');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Imported JSON must be an object');
    }

    const container = parsed as Record<string, unknown>;
    const rawMap =
        container.overrides && typeof container.overrides === 'object' && !Array.isArray(container.overrides)
            ? (container.overrides as Record<string, unknown>)
            : container;

    const sanitizedOverrides: SelectorOverridesByHost = {};

    for (const [hostKey, hostVal] of Object.entries(rawMap)) {
        if (!VALID_HOSTS.has(hostKey)) {
            throw new Error(`Unsupported host "${hostKey}" in imported config`);
        }
        if (!hostVal || typeof hostVal !== 'object' || Array.isArray(hostVal)) {
            throw new Error(`Invalid selector map for host "${hostKey}"`);
        }

        const host = hostKey as Host;
        const defaults = DEFAULT_SELECTORS[host] || {};
        const hostDiff: ProviderSelectorMap = {};

        for (const [fieldKey, fieldRaw] of Object.entries(hostVal as Record<string, unknown>)) {
            const sanitized = sanitizeSelectorValue(fieldRaw);
            if (!sanitized) {
                throw new Error(`Selector "${host}.${fieldKey}" must be a non-empty string or string[]`);
            }
            const validation = validateSelectorValue(sanitized);
            if (!validation.valid) {
                throw new Error(`Invalid CSS selector at "${host}.${fieldKey}": ${validation.error}`);
            }
            if (!areSelectorValuesEqual(sanitized, defaults[fieldKey])) {
                hostDiff[fieldKey] = cloneSelectorValue(sanitized);
            }
        }

        if (Object.keys(hostDiff).length > 0) {
            sanitizedOverrides[host] = hostDiff;
        }
    }

    const storage = getStorageArea();
    if (storage) {
        await storage.set({ [SELECTOR_STORAGE_KEY]: sanitizedOverrides });
    }
    return sanitizedOverrides;
}

export function countCustomizedFields(
    host: Host,
    overrides: SelectorOverridesByHost
): number {
    const hostMap = overrides[host];
    if (!hostMap) return 0;
    const defaults = DEFAULT_SELECTORS[host] || {};
    return Object.entries(hostMap).filter(
        ([key, val]) => !areSelectorValuesEqual(val, defaults[key])
    ).length;
}

export function subscribeSelectorChanges(
    host: Host,
    callback: (resolved: ProviderSelectorMap) => void
): () => void {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
        return () => undefined;
    }

    const listener = (
        changes: { [key: string]: chrome.storage.StorageChange },
        areaName: string
    ) => {
        if (areaName !== 'local') return;
        const change = changes[SELECTOR_STORAGE_KEY];
        if (!change) return;
        const nextOverrides = (change.newValue || {}) as SelectorOverridesByHost;
        callback(resolveHostSelectors(host, nextOverrides));
    };

    chrome.storage.onChanged.addListener(listener);
    return () => {
        chrome.storage.onChanged.removeListener(listener);
    };
}
