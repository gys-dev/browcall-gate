import { WorkspaceWorkingMemory } from 'interfaces';
import { Host } from '../interface';
import { HistoryScopeMode } from './config';

export type SummarySlot = 'project_info' | 'current_task' | 'manual';
export type SummaryEntrySource = 'auto_5_turns' | 'auto_batch' | 'manual' | 'edited';

export interface SummaryHistoryEntry {
    id: string;
    slot?: SummarySlot;
    provider?: Host;
    workspaceId?: string;
    createdAt: string;
    updatedAt: string;
    turnStart: number;
    turnEnd: number;
    summary: string;
    enabled: boolean;
    source: SummaryEntrySource;
}

export interface SummarySlotsView {
    projectInfo: SummaryHistoryEntry | null;
    currentTask: SummaryHistoryEntry | null;
    extraEntries: SummaryHistoryEntry[];
}

export interface FormatReloadHistoryOptions {
    maxTotalChars?: number;
    projectInfoMaxChars?: number;
    currentTaskMaxChars?: number;
    noTruncate?: boolean;
}

export interface HistoryScopePreferences {
    tabOverrides: Record<string, HistoryScopeMode>;
}

export const SUMMARY_HISTORY_STORAGE_KEY = 'browcall.summaryHistory.v1';
export const SUMMARY_HISTORY_BY_TAB_STORAGE_KEY = 'browcall.summaryHistory.byTab.v1';
export const SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY = 'browcall.summaryHistory.byWorkspace.v1';
export const HISTORY_SCOPE_PREFS_STORAGE_KEY = 'browcall.historyScopePrefs.v1';
export const WORKING_MEMORY_STORAGE_KEY = 'browcall.workingMemory.v1';

const MAX_HISTORY_ENTRIES = 100;
const DEFAULT_MAX_RELOAD_HISTORY_CHARS = 3_800;
const DEFAULT_PROJECT_INFO_MAX_CHARS = 1_500;
const DEFAULT_CURRENT_TASK_MAX_CHARS = 2_000;
const TRUNCATE_SUFFIX = '\n...[truncated]';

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

export function truncateToCharBudget(text: string, maxChars: number): string {
    const normalized = (text || '').trim();
    if (maxChars <= 0) return '';
    if (normalized.length <= maxChars) return normalized;
    if (maxChars <= TRUNCATE_SUFFIX.length + 12) {
        if (maxChars <= 3) return normalized.slice(0, maxChars);
        return `${normalized.slice(0, maxChars - 3).trimEnd()}...`;
    }
    const rawLimit = maxChars - TRUNCATE_SUFFIX.length;
    let slice = normalized.slice(0, rawLimit);
    const minBreak = Math.floor(rawLimit * 0.75);
    const lastNewline = slice.lastIndexOf('\n');
    const lastSpace = slice.lastIndexOf(' ');
    if (lastNewline >= minBreak) {
        slice = slice.slice(0, lastNewline);
    } else if (lastSpace >= minBreak) {
        slice = slice.slice(0, lastSpace);
    }
    return `${slice.trimEnd()}${TRUNCATE_SUFFIX}`;
}

function sanitizeSlot(value: unknown): SummarySlot | undefined {
    if (value === 'project_info' || value === 'current_task' || value === 'manual') {
        return value;
    }
    return undefined;
}

function sanitizeSource(value: unknown): SummaryEntrySource {
    if (
        value === 'auto_5_turns' ||
        value === 'auto_batch' ||
        value === 'manual' ||
        value === 'edited'
    ) {
        return value;
    }
    return 'auto_batch';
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
            slot: sanitizeSlot(obj.slot),
            provider: typeof obj.provider === 'string' && obj.provider ? (obj.provider as Host) : undefined,
            workspaceId: typeof obj.workspaceId === 'string' && obj.workspaceId ? obj.workspaceId : undefined,
            createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
            updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
            turnStart: typeof obj.turnStart === 'number' && Number.isFinite(obj.turnStart) ? obj.turnStart : 1,
            turnEnd: typeof obj.turnEnd === 'number' && Number.isFinite(obj.turnEnd) ? obj.turnEnd : 1,
            summary,
            enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
            source: sanitizeSource(obj.source),
        });
    }
    return entries.slice(-MAX_HISTORY_ENTRIES);
}

function sanitizeHistoryMap(raw: unknown): Record<string, SummaryHistoryEntry[]> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, SummaryHistoryEntry[]> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const sanitized = sanitizeEntries(value);
        if (sanitized.length > 0) {
            out[key] = sanitized;
        }
    }
    return out;
}

function sanitizeScopePreferences(raw: unknown): HistoryScopePreferences {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { tabOverrides: {} };
    }
    const obj = raw as { tabOverrides?: Record<string, unknown> };
    const tabOverrides: Record<string, HistoryScopeMode> = {};
    if (obj.tabOverrides && typeof obj.tabOverrides === 'object') {
        for (const [k, v] of Object.entries(obj.tabOverrides)) {
            if (v === 'workspace' || v === 'tab') {
                tabOverrides[k] = v;
            }
        }
    }
    return { tabOverrides };
}

export async function getTabHistoryScopeOverride(tabId?: number): Promise<HistoryScopeMode | null> {
    if (typeof tabId !== 'number') return null;
    const storage = getStorageArea();
    if (!storage) return null;
    const res = await storage.get(HISTORY_SCOPE_PREFS_STORAGE_KEY);
    const prefs = sanitizeScopePreferences(res?.[HISTORY_SCOPE_PREFS_STORAGE_KEY]);
    return prefs.tabOverrides[String(tabId)] || null;
}

export async function setTabHistoryScopeOverride(
    tabId: number,
    scope: HistoryScopeMode | 'default'
): Promise<void> {
    const storage = getStorageArea();
    if (!storage) return;
    const res = await storage.get(HISTORY_SCOPE_PREFS_STORAGE_KEY);
    const prefs = sanitizeScopePreferences(res?.[HISTORY_SCOPE_PREFS_STORAGE_KEY]);
    if (scope === 'default') {
        delete prefs.tabOverrides[String(tabId)];
    } else {
        prefs.tabOverrides[String(tabId)] = scope;
    }
    await storage.set({ [HISTORY_SCOPE_PREFS_STORAGE_KEY]: prefs });
}

export async function resolveEffectiveHistoryScope(options: {
    tabId?: number;
    workspaceId?: string;
    defaultScope?: HistoryScopeMode;
}): Promise<HistoryScopeMode> {
    const override = await getTabHistoryScopeOverride(options.tabId);
    const desired = override ?? options.defaultScope ?? 'workspace';
    if (desired === 'workspace' && options.workspaceId?.trim()) {
        return 'workspace';
    }
    return 'tab';
}

export async function listKnownHistoryWorkspaces(): Promise<string[]> {
    const storage = getStorageArea();
    if (!storage) return [];
    const res = await storage.get(SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY);
    const byWs = sanitizeHistoryMap(res?.[SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]);
    return Object.keys(byWs).sort();
}

export async function getSummaryHistory(
    workspaceId?: string,
    tabId?: number,
    scope?: HistoryScopeMode
): Promise<SummaryHistoryEntry[]> {
    const storage = getStorageArea();
    if (!storage) return [];
    const normalizedWs = workspaceId?.trim() || undefined;
    let all: SummaryHistoryEntry[];

    if (scope === 'workspace' && normalizedWs) {
        const res = await storage.get(SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY);
        const byWs = sanitizeHistoryMap(res?.[SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]);
        all = byWs[normalizedWs] || [];
    } else if (typeof tabId === 'number') {
        const res = await storage.get(SUMMARY_HISTORY_BY_TAB_STORAGE_KEY);
        const byTab = sanitizeHistoryMap(res?.[SUMMARY_HISTORY_BY_TAB_STORAGE_KEY]);
        all = byTab[String(tabId)] || [];
    } else if (normalizedWs && scope !== 'tab') {
        const res = await storage.get(SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY);
        const byWs = sanitizeHistoryMap(res?.[SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]);
        all = byWs[normalizedWs] || [];
    } else {
        const res = await storage.get(SUMMARY_HISTORY_STORAGE_KEY);
        all = sanitizeEntries(res?.[SUMMARY_HISTORY_STORAGE_KEY]);
    }
    if (!normalizedWs) return all;
    return all.filter((entry) => !entry.workspaceId || entry.workspaceId === normalizedWs);
}

export function splitSummarySlots(entries: SummaryHistoryEntry[]): SummarySlotsView {
    let projectInfo: SummaryHistoryEntry | null = null;
    let currentTask: SummaryHistoryEntry | null = null;
    const extraEntries: SummaryHistoryEntry[] = [];

    for (const entry of entries) {
        if (entry.slot === 'project_info') {
            projectInfo = entry;
        } else if (entry.slot === 'current_task') {
            currentTask = entry;
        } else {
            extraEntries.push(entry);
        }
    }

    return { projectInfo, currentTask, extraEntries };
}

export async function getSummarySlots(
    workspaceId?: string,
    tabId?: number,
    scope?: HistoryScopeMode
): Promise<SummarySlotsView> {
    const entries = await getSummaryHistory(workspaceId, tabId, scope);
    return splitSummarySlots(entries);
}

export async function saveSummaryHistory(
    entries: SummaryHistoryEntry[],
    tabId?: number,
    workspaceId?: string,
    scope?: HistoryScopeMode
): Promise<SummaryHistoryEntry[]> {
    const normalizedWs = workspaceId?.trim() || undefined;
    const withWorkspace = normalizedWs
        ? entries.map((e) => (e.workspaceId ? e : { ...e, workspaceId: normalizedWs }))
        : entries;
    const sanitized = sanitizeEntries(withWorkspace);
    const storage = getStorageArea();
    if (storage) {
        if (scope === 'workspace' && normalizedWs) {
            const res = await storage.get(SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY);
            const byWs = sanitizeHistoryMap(res?.[SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]);
            if (sanitized.length > 0) {
                byWs[normalizedWs] = sanitized;
            } else {
                delete byWs[normalizedWs];
            }
            await storage.set({ [SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]: byWs });
        } else if (typeof tabId === 'number') {
            const res = await storage.get(SUMMARY_HISTORY_BY_TAB_STORAGE_KEY);
            const byTab = sanitizeHistoryMap(res?.[SUMMARY_HISTORY_BY_TAB_STORAGE_KEY]);
            if (sanitized.length > 0) {
                byTab[String(tabId)] = sanitized;
            } else {
                delete byTab[String(tabId)];
            }
            await storage.set({ [SUMMARY_HISTORY_BY_TAB_STORAGE_KEY]: byTab });
        } else if (normalizedWs && scope !== 'tab') {
            const res = await storage.get(SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY);
            const byWs = sanitizeHistoryMap(res?.[SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]);
            if (sanitized.length > 0) {
                byWs[normalizedWs] = sanitized;
            } else {
                delete byWs[normalizedWs];
            }
            await storage.set({ [SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]: byWs });
        } else {
            await storage.set({ [SUMMARY_HISTORY_STORAGE_KEY]: sanitized });
        }
    }
    return sanitized;
}

export async function upsertSummarySlot(input: {
    slot: 'project_info' | 'current_task';
    summary: string;
    turnStart: number;
    turnEnd: number;
    maxChars?: number;
    noTruncate?: boolean;
    enabled?: boolean;
    source?: SummaryEntrySource;
    workspaceId?: string;
    provider?: Host;
    tabId?: number;
    scope?: HistoryScopeMode;
}): Promise<SummaryHistoryEntry[]> {
    const rawTrimmed = (input.summary || '').trim();
    const defaultMax =
        input.slot === 'project_info'
            ? DEFAULT_PROJECT_INFO_MAX_CHARS
            : DEFAULT_CURRENT_TASK_MAX_CHARS;
    const bounded = input.noTruncate
        ? rawTrimmed
        : truncateToCharBudget(rawTrimmed, input.maxChars ?? defaultMax);
    if (!bounded) {
        return getSummaryHistory(input.workspaceId, input.tabId, input.scope);
    }

    const now = new Date().toISOString();
    const current = await getSummaryHistory(input.workspaceId, input.tabId, input.scope);
    const normTurnStart = Math.max(1, Math.round(input.turnStart));
    const normTurnEnd = Math.max(normTurnStart, Math.round(input.turnEnd));

    const matchIndex = current.findIndex(
        (entry) =>
            entry.slot === input.slot &&
            (input.workspaceId ? entry.workspaceId === input.workspaceId : !entry.workspaceId)
    );

    if (matchIndex >= 0) {
        const existing = current[matchIndex];
        const next = [...current];
        next[matchIndex] = {
            ...existing,
            slot: input.slot,
            provider: input.provider ?? existing.provider,
            workspaceId: input.workspaceId ?? existing.workspaceId,
            updatedAt: now,
            turnStart: normTurnStart,
            turnEnd: normTurnEnd,
            summary: bounded,
            enabled: input.enabled ?? existing.enabled,
            source: input.source ?? 'auto_batch',
        };
        return saveSummaryHistory(next, input.tabId, input.workspaceId, input.scope);
    }

    const created: SummaryHistoryEntry = {
        id: makeId(),
        slot: input.slot,
        provider: input.provider,
        workspaceId: input.workspaceId,
        createdAt: now,
        updatedAt: now,
        turnStart: normTurnStart,
        turnEnd: normTurnEnd,
        summary: bounded,
        enabled: input.enabled ?? true,
        source: input.source ?? 'auto_batch',
    };

    const projectEntries = current.filter((e) => e.slot === 'project_info');
    const taskEntries = current.filter((e) => e.slot === 'current_task');
    const otherEntries = current.filter(
        (e) => e.slot !== 'project_info' && e.slot !== 'current_task'
    );

    if (input.slot === 'project_info') {
        return saveSummaryHistory(
            [created, ...projectEntries, ...taskEntries, ...otherEntries],
            input.tabId,
            input.workspaceId,
            input.scope
        );
    }
    return saveSummaryHistory(
        [...projectEntries, created, ...taskEntries, ...otherEntries],
        input.tabId,
        input.workspaceId,
        input.scope
    );
}

export async function appendSummaryHistoryEntry(input: {
    summary: string;
    turnStart: number;
    turnEnd: number;
    enabled?: boolean;
    source?: SummaryEntrySource;
    workspaceId?: string;
    slot?: SummarySlot;
    provider?: Host;
    maxChars?: number;
    noTruncate?: boolean;
    tabId?: number;
    scope?: HistoryScopeMode;
}): Promise<SummaryHistoryEntry[]> {
    if (input.slot === 'project_info' || input.slot === 'current_task') {
        return upsertSummarySlot({
            slot: input.slot,
            summary: input.summary,
            turnStart: input.turnStart,
            turnEnd: input.turnEnd,
            enabled: input.enabled,
            source: input.source,
            workspaceId: input.workspaceId,
            provider: input.provider,
            maxChars: input.maxChars,
            noTruncate: input.noTruncate,
            tabId: input.tabId,
            scope: input.scope,
        });
    }

    const rawTrimmed = (input.summary || '').trim();
    const trimmed =
        !input.noTruncate && typeof input.maxChars === 'number'
            ? truncateToCharBudget(rawTrimmed, input.maxChars)
            : rawTrimmed;
    if (!trimmed) {
        return getSummaryHistory(input.workspaceId, input.tabId, input.scope);
    }
    const now = new Date().toISOString();
    const current = await getSummaryHistory(input.workspaceId, input.tabId, input.scope);
    const entry: SummaryHistoryEntry = {
        id: makeId(),
        slot: input.slot ?? 'manual',
        provider: input.provider,
        workspaceId: input.workspaceId,
        createdAt: now,
        updatedAt: now,
        turnStart: Math.max(1, Math.round(input.turnStart)),
        turnEnd: Math.max(1, Math.round(input.turnEnd)),
        summary: trimmed,
        enabled: input.enabled ?? true,
        source: input.source ?? 'auto_batch',
    };
    return saveSummaryHistory([...current, entry], input.tabId, input.workspaceId, input.scope);
}

export async function updateSummaryHistoryEntry(
    id: string,
    patch: { summary?: string; enabled?: boolean; maxChars?: number; noTruncate?: boolean },
    tabId?: number,
    workspaceId?: string,
    scope?: HistoryScopeMode
): Promise<SummaryHistoryEntry[]> {
    const current = await getSummaryHistory(workspaceId, tabId, scope);
    const now = new Date().toISOString();
    const next = current
        .map((entry) => {
            if (entry.id !== id) return entry;
            let nextSummary =
                typeof patch.summary === 'string' ? patch.summary.trim() : entry.summary;
            if (
                typeof patch.summary === 'string' &&
                !patch.noTruncate &&
                typeof patch.maxChars === 'number'
            ) {
                nextSummary = truncateToCharBudget(nextSummary, patch.maxChars);
            }
            return {
                ...entry,
                summary: nextSummary,
                enabled: typeof patch.enabled === 'boolean' ? patch.enabled : entry.enabled,
                updatedAt: now,
                source: typeof patch.summary === 'string' ? ('edited' as const) : entry.source,
            };
        })
        .filter((entry) => entry.summary.length > 0);
    return saveSummaryHistory(next, tabId, workspaceId, scope);
}

export async function deleteSummaryHistoryEntry(
    id: string,
    tabId?: number,
    workspaceId?: string,
    scope?: HistoryScopeMode
): Promise<SummaryHistoryEntry[]> {
    const current = await getSummaryHistory(workspaceId, tabId, scope);
    return saveSummaryHistory(
        current.filter((entry) => entry.id !== id),
        tabId,
        workspaceId,
        scope
    );
}

export async function clearSummaryHistory(
    tabId?: number,
    workspaceId?: string,
    scope?: HistoryScopeMode
): Promise<SummaryHistoryEntry[]> {
    return saveSummaryHistory([], tabId, workspaceId, scope);
}

export async function migrateTabSummaryHistory(fromTabId: number, toTabId: number): Promise<void> {
    const storage = getStorageArea();
    if (!storage || fromTabId === toTabId) return;
    const tabRes = await storage.get(SUMMARY_HISTORY_BY_TAB_STORAGE_KEY);
    const byTab = sanitizeHistoryMap(tabRes?.[SUMMARY_HISTORY_BY_TAB_STORAGE_KEY]);
    const fromEntries = byTab[String(fromTabId)];
    if (fromEntries && fromEntries.length > 0) {
        byTab[String(toTabId)] = fromEntries;
        delete byTab[String(fromTabId)];
        await storage.set({ [SUMMARY_HISTORY_BY_TAB_STORAGE_KEY]: byTab });
    }
    const prefsRes = await storage.get(HISTORY_SCOPE_PREFS_STORAGE_KEY);
    const prefs = sanitizeScopePreferences(prefsRes?.[HISTORY_SCOPE_PREFS_STORAGE_KEY]);
    if (prefs.tabOverrides[String(fromTabId)]) {
        prefs.tabOverrides[String(toTabId)] = prefs.tabOverrides[String(fromTabId)];
        delete prefs.tabOverrides[String(fromTabId)];
        await storage.set({ [HISTORY_SCOPE_PREFS_STORAGE_KEY]: prefs });
    }
}

export async function promoteTabHistoryToWorkspace(
    tabId: number,
    workspaceId: string
): Promise<void> {
    const storage = getStorageArea();
    const normalizedWs = workspaceId.trim();
    if (!storage || !normalizedWs) return;
    const tabRes = await storage.get(SUMMARY_HISTORY_BY_TAB_STORAGE_KEY);
    const byTab = sanitizeHistoryMap(tabRes?.[SUMMARY_HISTORY_BY_TAB_STORAGE_KEY]);
    const tabEntries = byTab[String(tabId)];
    if (!tabEntries || tabEntries.length === 0) return;

    const wsRes = await storage.get(SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY);
    const byWs = sanitizeHistoryMap(wsRes?.[SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]);
    const existingWs = byWs[normalizedWs] || [];
    const merged = [...existingWs];
    for (const entry of tabEntries) {
        const stamped = { ...entry, workspaceId: normalizedWs };
        if (stamped.slot === 'project_info' || stamped.slot === 'current_task') {
            const idx = merged.findIndex((e) => e.slot === stamped.slot);
            if (idx >= 0) {
                if (stamped.updatedAt > merged[idx].updatedAt) {
                    merged[idx] = stamped;
                }
            } else {
                merged.push(stamped);
            }
        } else if (!merged.some((e) => e.id === stamped.id)) {
            merged.push(stamped);
        }
    }
    byWs[normalizedWs] = sanitizeEntries(merged);
    delete byTab[String(tabId)];
    await storage.set({
        [SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY]: byWs,
        [SUMMARY_HISTORY_BY_TAB_STORAGE_KEY]: byTab,
    });
}

export async function getWorkspaceWorkingMemory(
    workspaceId: string
): Promise<WorkspaceWorkingMemory | null> {
    const storage = getStorageArea();
    if (!storage || !workspaceId) return null;
    const res = await storage.get(WORKING_MEMORY_STORAGE_KEY);
    const map = res?.[WORKING_MEMORY_STORAGE_KEY] as Record<string, WorkspaceWorkingMemory> | undefined;
    return map?.[workspaceId] || null;
}

export async function saveWorkspaceWorkingMemory(
    memory: WorkspaceWorkingMemory
): Promise<void> {
    const storage = getStorageArea();
    if (!storage || !memory.workspaceId) return;
    const res = await storage.get(WORKING_MEMORY_STORAGE_KEY);
    const map = (res?.[WORKING_MEMORY_STORAGE_KEY] as Record<string, WorkspaceWorkingMemory> | undefined) || {};
    map[memory.workspaceId] = {
        ...memory,
        updatedAt: new Date().toISOString(),
    };
    await storage.set({ [WORKING_MEMORY_STORAGE_KEY]: map });
}

export function formatSummaryHistoryForReload(
    entries: SummaryHistoryEntry[],
    workingMemory?: WorkspaceWorkingMemory | null,
    options: FormatReloadHistoryOptions = {}
): string {
    const noTruncate = Boolean(options.noTruncate);
    const maxTotalChars = Math.max(400, options.maxTotalChars ?? DEFAULT_MAX_RELOAD_HISTORY_CHARS);
    const projectInfoMaxChars = Math.max(
        200,
        options.projectInfoMaxChars ?? DEFAULT_PROJECT_INFO_MAX_CHARS
    );
    const currentTaskMaxChars = Math.max(
        200,
        options.currentTaskMaxChars ?? DEFAULT_CURRENT_TASK_MAX_CHARS
    );

    const active = entries.filter((entry) => entry.enabled && entry.summary.trim().length > 0);
    const { projectInfo, currentTask, extraEntries } = splitSummarySlots(active);
    const parts: string[] = [];
    let remaining = noTruncate ? Number.MAX_SAFE_INTEGER : maxTotalChars;

    const pushSection = (header: string, body: string, maxSectionBodyChars: number) => {
        if (noTruncate) {
            const cleanBody = (body || '').trim();
            if (!cleanBody) return;
            parts.push(`${header}\n${cleanBody}`);
            return;
        }
        if (remaining <= header.length + 12) return;
        const allowedBody = Math.min(maxSectionBodyChars, remaining - header.length - 3);
        const boundedBody = truncateToCharBudget(body, allowedBody);
        if (!boundedBody) return;
        const block = `${header}\n${boundedBody}`;
        parts.push(block);
        remaining -= block.length + 2;
    };

    if (projectInfo && currentTask) {
        const balancedProjMax = Math.min(
            projectInfoMaxChars,
            Math.max(300, Math.floor(maxTotalChars * 0.42))
        );
        pushSection('[Project Information]', projectInfo.summary, balancedProjMax);
    } else if (projectInfo) {
        pushSection('[Project Information]', projectInfo.summary, projectInfoMaxChars);
    }

    if (currentTask) {
        pushSection(
            `[Current Task (Turns ${currentTask.turnStart}-${currentTask.turnEnd})]`,
            currentTask.summary,
            currentTaskMaxChars
        );
    }

    if (workingMemory && (noTruncate || remaining > 120)) {
        const memLines = [`Goal: ${workingMemory.goal}`];
        if (workingMemory.plan) memLines.push(`Plan: ${workingMemory.plan}`);
        if (workingMemory.filesTouched.length > 0) {
            memLines.push(`Files Touched: ${workingMemory.filesTouched.join(', ')}`);
        }
        if (workingMemory.openErrors.length > 0) {
            memLines.push(`Open Errors:\n${workingMemory.openErrors.join('\n')}`);
        }
        pushSection(
            `[Workspace Working Memory: ${workingMemory.workspaceId}]`,
            memLines.join('\n'),
            remaining
        );
    }

    if (extraEntries.length > 0 && (noTruncate || remaining > 80)) {
        for (let i = 0; i < extraEntries.length; i++) {
            if (!noTruncate && remaining <= 80) break;
            const entry = extraEntries[i];
            const label =
                entry.source === 'manual'
                    ? `Manual Note #${i + 1}`
                    : `Turns ${entry.turnStart}-${entry.turnEnd}`;
            pushSection(`[${label}]`, entry.summary, Math.min(currentTaskMaxChars, remaining));
        }
    }

    const joined = parts.join('\n\n');
    return noTruncate ? joined : truncateToCharBudget(joined, maxTotalChars);
}

export function subscribeSummaryHistory(
    callback: (entries: SummaryHistoryEntry[]) => void,
    tabId?: number,
    workspaceId?: string,
    scope?: HistoryScopeMode
): () => void {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
        return () => undefined;
    }

    const normalizedWs = workspaceId?.trim() || undefined;
    const listener = (
        changes: { [key: string]: chrome.storage.StorageChange },
        areaName: string
    ) => {
        if (areaName !== 'local') return;
        if (scope === 'workspace' && normalizedWs) {
            const change = changes[SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY];
            if (!change) return;
            const byWs = sanitizeHistoryMap(change.newValue);
            callback(byWs[normalizedWs] || []);
            return;
        }
        if (typeof tabId === 'number') {
            const change = changes[SUMMARY_HISTORY_BY_TAB_STORAGE_KEY];
            if (!change) return;
            const byTab = sanitizeHistoryMap(change.newValue);
            callback(byTab[String(tabId)] || []);
            return;
        }
        if (normalizedWs && scope !== 'tab') {
            const change = changes[SUMMARY_HISTORY_BY_WORKSPACE_STORAGE_KEY];
            if (!change) return;
            const byWs = sanitizeHistoryMap(change.newValue);
            callback(byWs[normalizedWs] || []);
            return;
        }
        const change = changes[SUMMARY_HISTORY_STORAGE_KEY];
        if (!change) return;
        callback(sanitizeEntries(change.newValue));
    };

    chrome.storage.onChanged.addListener(listener);
    return () => {
        chrome.storage.onChanged.removeListener(listener);
    };
}
