// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CONTEXT_ROTATION_STORAGE_KEY,
    DEFAULT_CONTEXT_ROTATION_CONFIG,
    getContextRotationConfig,
    resetContextRotationConfig,
    saveContextRotationConfig,
} from '../config';

describe('context-rotation config store', () => {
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

    it('returns default config with 5-turn summary interval and no token counting', async () => {
        const cfg = await getContextRotationConfig();
        expect(cfg).toEqual(DEFAULT_CONTEXT_ROTATION_CONFIG);
        expect(cfg.summaryIntervalTurns).toBe(5);
        expect(cfg.reachTimeoutMs).toBe(15_000);
    });

    it('persists and clamps switchMode, summaryIntervalTurns, and reachTimeoutMs', async () => {
        const saved = await saveContextRotationConfig({
            switchMode: 'new_chrome_tab',
            closeOldTabOnSwitch: true,
            summaryIntervalTurns: 8,
            reachTimeoutMs: 1000, // clamped to min 3000
        });
        expect(saved.switchMode).toBe('new_chrome_tab');
        expect(saved.closeOldTabOnSwitch).toBe(true);
        expect(saved.summaryIntervalTurns).toBe(8);
        expect(saved.reachTimeoutMs).toBe(3000);
        expect(storageData[CONTEXT_ROTATION_STORAGE_KEY]).toEqual(saved);

        const reset = await resetContextRotationConfig();
        expect(reset).toEqual(DEFAULT_CONTEXT_ROTATION_CONFIG);
    });
});
