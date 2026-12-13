// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    appendSummaryHistoryEntry,
    clearSummaryHistory,
    deleteSummaryHistoryEntry,
    formatSummaryHistoryForReload,
    getSummaryHistory,
    updateSummaryHistoryEntry,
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

    it('appends, edits, toggles, deletes, and formats enabled history entries for reload', async () => {
        await appendSummaryHistoryEntry({
            summary: 'First 5 turns summary',
            turnStart: 1,
            turnEnd: 5,
            source: 'auto_5_turns',
        });
        await appendSummaryHistoryEntry({
            summary: 'Turns 6-10 summary',
            turnStart: 6,
            turnEnd: 10,
            source: 'auto_5_turns',
        });

        let list = await getSummaryHistory();
        expect(list).toHaveLength(2);

        list = await updateSummaryHistoryEntry(list[0].id, {
            summary: 'User edited turns 1-5 summary',
        });
        expect(list[0].source).toBe('edited');
        expect(list[0].summary).toBe('User edited turns 1-5 summary');

        // Disable second entry and verify only enabled entry is formatted for reload
        list = await updateSummaryHistoryEntry(list[1].id, { enabled: false });
        const formatted = formatSummaryHistoryForReload(list);
        expect(formatted).toContain('User edited turns 1-5 summary');
        expect(formatted).not.toContain('Turns 6-10 summary');

        list = await deleteSummaryHistoryEntry(list[0].id);
        expect(list).toHaveLength(1);

        list = await clearSummaryHistory();
        expect(list).toHaveLength(0);
    });
});
