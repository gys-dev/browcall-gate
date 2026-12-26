// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Host } from '../../interface';
import {
    CONTEXT_ROTATION_STORAGE_KEY,
    DEFAULT_CONTEXT_ROTATION_CONFIG,
    getAllProviderContextRotationConfigs,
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

    it('returns default config with 3-turn summary interval, stay-in-tab mode, and text limits', async () => {
        const cfg = await getContextRotationConfig(Host.ChatGPT);
        expect(cfg).toEqual(DEFAULT_CONTEXT_ROTATION_CONFIG);
        expect(cfg.summaryIntervalTurns).toBe(3);
        expect(cfg.switchMode).toBe('in_tab_new_chat');
        expect(cfg.projectInfoMaxChars).toBe(1_500);
        expect(cfg.currentTaskMaxChars).toBe(2_000);
        expect(cfg.maxReloadHistoryChars).toBe(3_800);
        expect(cfg.maxReloadSystemChars).toBe(1_200);
        expect(cfg.reachTimeoutMs).toBe(15_000);
        expect(cfg.noTruncateHistory).toBe(true);
        expect(cfg.defaultHistoryScope).toBe('workspace');
        expect(cfg.clearHistoryOnDisconnect).toBe(true);
    });

    it('persists per-provider overrides independently and clamps limits', async () => {
        const savedChatGPT = await saveContextRotationConfig(
            {
                summaryIntervalTurns: 4,
                projectInfoMaxChars: 100, // clamped to min 400
                maxReloadHistoryChars: 99_999, // clamped to max 7000
                reachTimeoutMs: 1_000, // clamped to min 3000
            },
            Host.ChatGPT
        );
        expect(savedChatGPT.summaryIntervalTurns).toBe(4);
        expect(savedChatGPT.projectInfoMaxChars).toBe(400);
        expect(savedChatGPT.maxReloadHistoryChars).toBe(7_000);
        expect(savedChatGPT.reachTimeoutMs).toBe(3_000);

        const claudeCfg = await getContextRotationConfig(Host.Claude);
        expect(claudeCfg.summaryIntervalTurns).toBe(3);
        expect(claudeCfg.projectInfoMaxChars).toBe(1_500);

        const savedClaude = await saveContextRotationConfig(
            { summaryIntervalTurns: 6, currentTaskMaxChars: 2_400 },
            Host.Claude
        );
        expect(savedClaude.summaryIntervalTurns).toBe(6);
        expect(savedClaude.currentTaskMaxChars).toBe(2_400);

        const store = await getAllProviderContextRotationConfigs();
        expect(store.providers[Host.ChatGPT]?.summaryIntervalTurns).toBe(4);
        expect(store.providers[Host.Claude]?.summaryIntervalTurns).toBe(6);

        const resetChatGPT = await resetContextRotationConfig(Host.ChatGPT);
        expect(resetChatGPT).toEqual(DEFAULT_CONTEXT_ROTATION_CONFIG);
        expect((await getContextRotationConfig(Host.Claude)).summaryIntervalTurns).toBe(6);

        await resetContextRotationConfig();
        expect((await getContextRotationConfig(Host.Claude)).summaryIntervalTurns).toBe(3);
    });

    it('migrates legacy flat config object cleanly', async () => {
        storageData[CONTEXT_ROTATION_STORAGE_KEY] = {
            enabled: true,
            switchMode: 'in_tab_new_chat',
            summaryIntervalTurns: 5,
            reachTimeoutMs: 12_000,
        };
        const cfg = await getContextRotationConfig(Host.ChatGPT);
        expect(cfg.summaryIntervalTurns).toBe(5);
        expect(cfg.reachTimeoutMs).toBe(12_000);
        expect(cfg.projectInfoMaxChars).toBe(1_500);
    });
});
