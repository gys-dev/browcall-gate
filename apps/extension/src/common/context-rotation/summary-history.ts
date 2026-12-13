export type SummaryEntrySource = 'auto_5_turns' | 'manual' | 'edited';

export interface SummaryHistoryEntry {
    id: string;
    createdAt: string;
    updatedAt: string;
    turnStart: number;
    turnEnd: number;
    summary: string;
    enabled: boolean;
    source: SummaryEntrySource;
}

export const SUMMARY_HISTORY_STORAGE_KEY = 'browcall.summaryHistory.v1';

const MAX_HISTORY_ENTRIES = 100;

function getStorageArea(): chrome.storage.StorageArea | null {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        return chrome.storage.local;
    }
    return null;
}

function makeId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `sum-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeEntries(raw: unknown): SummaryHistoryEntry[] {
    if (!Array.isArray(raw)) return [];
    const entries: SummaryHistoryEntry[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Partial<SummaryHistoryEntry>;
        const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
        if (!summary) continue;
        entries.push({
            id: typeof obj.id === 'string' && obj.id ? obj.id : makeId(),
            createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
            updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
            turnStart: typeof obj.turnStart === 'number' && Number.isFinite(obj.turnStart) ? obj.turnStart : 1,
            turnEnd: typeof obj.turnEnd === 'number' && Number.isFinite(obj.turnEnd) ? obj.turnEnd : 1,
            summary,
            enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
            source:
                obj.source === 'auto_5_turns' || obj.source === 'manual' || obj.source === 'edited'
                    ? obj.source
                    : 'auto_5_turns',
        });
    }
    return entries.slice(-MAX_HISTORY_ENTRIES);
}

export async function getSummaryHistory(): Promise<SummaryHistoryEntry[]> {
    const storage = getStorageArea();
    if (!storage) return [];
    const res = await storage.get(SUMMARY_HISTORY_STORAGE_KEY);
    return sanitizeEntries(res?.[SUMMARY_HISTORY_STORAGE_KEY]);
}

export async function saveSummaryHistory(
    entries: SummaryHistoryEntry[]
): Promise<SummaryHistoryEntry[]> {
    const sanitized = sanitizeEntries(entries);
    const storage = getStorageArea();
    if (storage) {
        await storage.set({ [SUMMARY_HISTORY_STORAGE_KEY]: sanitized });
    }
    return sanitized;
}

export async function appendSummaryHistoryEntry(input: {
    summary: string;
    turnStart: number;
    turnEnd: number;
    enabled?: boolean;
    source?: SummaryEntrySource;
}): Promise<SummaryHistoryEntry[]> {
    const trimmed = (input.summary || '').trim();
    if (!trimmed) {
        return getSummaryHistory();
    }
    const now = new Date().toISOString();
    const current = await getSummaryHistory();
    const entry: SummaryHistoryEntry = {
        id: makeId(),
        createdAt: now,
        updatedAt: now,
        turnStart: Math.max(1, Math.round(input.turnStart)),
        turnEnd: Math.max(1, Math.round(input.turnEnd)),
        summary: trimmed,
        enabled: input.enabled ?? true,
        source: input.source ?? 'auto_5_turns',
    };
    return saveSummaryHistory([...current, entry]);
}

export async function updateSummaryHistoryEntry(
    id: string,
    patch: { summary?: string; enabled?: boolean }
): Promise<SummaryHistoryEntry[]> {
    const current = await getSummaryHistory();
    const now = new Date().toISOString();
    const next = current
        .map((entry) => {
            if (entry.id !== id) return entry;
            const nextSummary =
                typeof patch.summary === 'string' ? patch.summary.trim() : entry.summary;
            return {
                ...entry,
                summary: nextSummary,
                enabled: typeof patch.enabled === 'boolean' ? patch.enabled : entry.enabled,
                updatedAt: now,
                source: typeof patch.summary === 'string' ? ('edited' as const) : entry.source,
            };
        })
        .filter((entry) => entry.summary.length > 0);
    return saveSummaryHistory(next);
}

export async function deleteSummaryHistoryEntry(id: string): Promise<SummaryHistoryEntry[]> {
    const current = await getSummaryHistory();
    return saveSummaryHistory(current.filter((entry) => entry.id !== id));
}

export async function clearSummaryHistory(): Promise<SummaryHistoryEntry[]> {
    return saveSummaryHistory([]);
}

export function formatSummaryHistoryForReload(entries: SummaryHistoryEntry[]): string {
    const active = entries.filter((entry) => entry.enabled && entry.summary.trim().length > 0);
    if (active.length === 0) return '';

    return active
        .map((entry, idx) => {
            const label =
                entry.source === 'manual'
                    ? `Manual Note #${idx + 1}`
                    : `Turns ${entry.turnStart}-${entry.turnEnd}`;
            return `[${label}]\n${entry.summary.trim()}`;
        })
        .join('\n\n');
}

export function subscribeSummaryHistory(
    callback: (entries: SummaryHistoryEntry[]) => void
): () => void {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
        return () => undefined;
    }

    const listener = (
        changes: { [key: string]: chrome.storage.StorageChange },
        areaName: string
    ) => {
        if (areaName !== 'local') return;
        const change = changes[SUMMARY_HISTORY_STORAGE_KEY];
        if (!change) return;
        callback(sanitizeEntries(change.newValue));
    };

    chrome.storage.onChanged.addListener(listener);
    return () => {
        chrome.storage.onChanged.removeListener(listener);
    };
}
