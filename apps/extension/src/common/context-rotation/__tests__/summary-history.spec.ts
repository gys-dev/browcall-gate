// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Host } from '../../interface';
import {
    appendSummaryHistoryEntry,
    clearSummaryHistory,
    deleteSummaryHistoryEntry,
    formatSummaryHistoryForReload,
    getSummaryHistory,
    getSummarySlots,
    getTabHistoryScopeOverride,
    migrateTabSummaryHistory,
    promoteTabHistoryToWorkspace,
    resolveEffectiveHistoryScope,
    setTabHistoryScopeOverride,
    updateSummaryHistoryEntry,
    upsertSummarySlot,
} from '../summary-history';

describe('summary-history store', () => {
    let storageData: Record<string, unknown>;

    beforeEach(() => {
        storageData = {};
        (globalThis as any).chrome = {
            storage: {
                local: {
                    get: vi.fn(async (key: string) => ({ [key]: storageData[key] })),
                    set: vi.fn(async (items: Record<string, unknown>) => {
                        Object.assign(storageData, items);
                    }),
                },
                onChanged: {
                    addListener: vi.fn(),
                    removeListener: vi.fn(),
                },
            },
        };
    });

    it('maintains two bounded slots (project_info and current_task) updated in-place and caps reload output', async () => {
        await upsertSummarySlot({
            slot: 'project_info',
            summary: 'Repo: Browcall Nx monorepo. Key files: config.ts, openai.ts.',
            turnStart: 1,
            turnEnd: 3,
            maxChars: 1500,
            provider: Host.ChatGPT,
        });

        await upsertSummarySlot({
            slot: 'current_task',
            summary: 'Goal: Batch 1 task state.',
            turnStart: 4,
            turnEnd: 6,
            maxChars: 2000,
            provider: Host.ChatGPT,
        });

        // Second current_task update replaces in-place instead of growing list
        await upsertSummarySlot({
            slot: 'current_task',
            summary: 'Goal: Batch 2 updated task state. Next: run tests.',
            turnStart: 7,
            turnEnd: 9,
            maxChars: 2000,
            provider: Host.ChatGPT,
        });

        const slots = await getSummarySlots();
        expect(slots.projectInfo?.summary).toContain('Browcall Nx monorepo');
        expect(slots.currentTask?.summary).toContain('Batch 2 updated task state');
        expect(slots.currentTask?.turnStart).toBe(7);
        expect(slots.currentTask?.turnEnd).toBe(9);
        expect(await getSummaryHistory()).toHaveLength(2);

        // Per-slot truncation
        await upsertSummarySlot({
            slot: 'project_info',
            summary: 'A'.repeat(2500),
            turnStart: 1,
            turnEnd: 3,
            maxChars: 500,
        });
        const updatedSlots = await getSummarySlots();
        expect(updatedSlots.projectInfo!.summary.length).toBeLessThanOrEqual(500);

        // Total reload formatting hard cap
        await upsertSummarySlot({
            slot: 'current_task',
            summary: 'B'.repeat(2500),
            turnStart: 7,
            turnEnd: 9,
            maxChars: 1500,
        });
        const list = await getSummaryHistory();
        const formatted = formatSummaryHistoryForReload(list, null, {
            maxTotalChars: 1200,
            projectInfoMaxChars: 500,
            currentTaskMaxChars: 1500,
        });
        expect(formatted.length).toBeLessThanOrEqual(1200);
        expect(formatted).toContain('[Project Information]');
        expect(formatted).toContain('[Current Task (Turns 7-9)]');
    });

    it('appends, edits, toggles, deletes, and formats legacy/manual entries for reload', async () => {
        await appendSummaryHistoryEntry({
            summary: 'First 3 turns summary',
            turnStart: 1,
            turnEnd: 3,
            source: 'auto_batch',
        });
        await appendSummaryHistoryEntry({
            summary: 'Turns 4-6 summary',
            turnStart: 4,
            turnEnd: 6,
            source: 'auto_batch',
        });

        let list = await getSummaryHistory();
        expect(list).toHaveLength(2);

        list = await updateSummaryHistoryEntry(list[0].id, {
            summary: 'User edited turns 1-3 summary',
        });
        expect(list[0].source).toBe('edited');
        expect(list[0].summary).toBe('User edited turns 1-3 summary');

        // Disable second entry and verify only enabled entry is formatted for reload
        list = await updateSummaryHistoryEntry(list[1].id, { enabled: false });
        const formatted = formatSummaryHistoryForReload(list);
        expect(formatted).toContain('User edited turns 1-3 summary');
        expect(formatted).not.toContain('Turns 4-6 summary');

        list = await deleteSummaryHistoryEntry(list[0].id);
        expect(list).toHaveLength(1);

        list = await clearSummaryHistory();
        expect(list).toHaveLength(0);
    });

    it('isolates summary history per tabId, migrates on rotation, and clears only disconnected tab', async () => {
        await upsertSummarySlot({
            slot: 'project_info',
            summary: 'Workspace A project info',
            turnStart: 1,
            turnEnd: 3,
            workspaceId: 'ws_a',
            tabId: 101,
        });
        await upsertSummarySlot({
            slot: 'project_info',
            summary: 'Workspace B project info',
            turnStart: 1,
            turnEnd: 3,
            workspaceId: 'ws_b',
            tabId: 202,
        });

        const tab1Entries = await getSummaryHistory(undefined, 101);
        const tab2Entries = await getSummaryHistory(undefined, 202);
        expect(tab1Entries).toHaveLength(1);
        expect(tab1Entries[0].summary).toBe('Workspace A project info');
        expect(tab2Entries).toHaveLength(1);
        expect(tab2Entries[0].summary).toBe('Workspace B project info');

        // Rotate Tab 101 -> Tab 109 preserves Workspace A history and clears 101
        await migrateTabSummaryHistory(101, 109);
        expect(await getSummaryHistory(undefined, 101)).toHaveLength(0);
        const rotatedEntries = await getSummaryHistory(undefined, 109);
        expect(rotatedEntries).toHaveLength(1);
        expect(rotatedEntries[0].summary).toBe('Workspace A project info');

        // User disconnects Tab 109 -> clears 109 without affecting Tab 202
        await clearSummaryHistory(109);
        expect(await getSummaryHistory(undefined, 109)).toHaveLength(0);
        const remainingTab2 = await getSummaryHistory(undefined, 202);
        expect(remainingTab2).toHaveLength(1);
        expect(remainingTab2[0].summary).toBe('Workspace B project info');
    });

    it('preserves full plan without truncation and supports workspace vs individual tabId overrides', async () => {
        const longPlan = `FULL_PLAN_START_${'X'.repeat(4500)}_FULL_PLAN_END`;
        await upsertSummarySlot({
            slot: 'current_task',
            summary: longPlan,
            turnStart: 1,
            turnEnd: 3,
            noTruncate: true,
            workspaceId: 'proj_alpha',
            scope: 'workspace',
        });

        const wsEntries = await getSummaryHistory('proj_alpha', undefined, 'workspace');
        expect(wsEntries).toHaveLength(1);
        expect(wsEntries[0].workspaceId).toBe('proj_alpha');
        expect(wsEntries[0].summary).toBe(longPlan);

        const fullReload = formatSummaryHistoryForReload(wsEntries, null, {
            maxTotalChars: 500,
            noTruncate: true,
        });
        expect(fullReload).toContain('FULL_PLAN_START_');
        expect(fullReload).toContain('_FULL_PLAN_END');
        expect(fullReload).not.toContain('...[truncated]');

        // Individual tabId override switches tab 77 from workspace mode to tab mode
        expect(
            await resolveEffectiveHistoryScope({ tabId: 77, workspaceId: 'proj_alpha', defaultScope: 'workspace' })
        ).toBe('workspace');
        await setTabHistoryScopeOverride(77, 'tab');
        expect(await getTabHistoryScopeOverride(77)).toBe('tab');
        expect(
            await resolveEffectiveHistoryScope({ tabId: 77, workspaceId: 'proj_alpha', defaultScope: 'workspace' })
        ).toBe('tab');

        // Tab entries created before workspace detection promote cleanly into workspace storage
        await upsertSummarySlot({
            slot: 'project_info',
            summary: 'Pre-bind project info',
            turnStart: 1,
            turnEnd: 3,
            tabId: 88,
            scope: 'tab',
        });
        await promoteTabHistoryToWorkspace(88, 'proj_beta');
        expect(await getSummaryHistory(undefined, 88, 'tab')).toHaveLength(0);
        const betaEntries = await getSummaryHistory('proj_beta', undefined, 'workspace');
        expect(betaEntries).toHaveLength(1);
        expect(betaEntries[0].workspaceId).toBe('proj_beta');
        expect(betaEntries[0].summary).toBe('Pre-bind project info');
    });
});
