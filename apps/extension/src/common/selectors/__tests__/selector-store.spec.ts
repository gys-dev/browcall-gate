// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Host } from '../../interface';
import { DEFAULT_SELECTORS } from '../defaults';
import {
    countCustomizedFields,
    exportAllOverrides,
    getResolvedSelectors,
    getSelectorOverrides,
    importOverrides,
    resetProviderSelectors,
    resetSelectorField,
    saveProviderSelectors,
    SELECTOR_STORAGE_KEY,
    updateSingleSelector,
} from '../selector-store';

describe('selector-store', () => {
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

    it('returns default selectors when no overrides exist', async () => {
        const resolved = await getResolvedSelectors(Host.ChatGPT);
        expect(resolved).toEqual(DEFAULT_SELECTORS[Host.ChatGPT]);
    });

    it('stores only diffs from defaults and prunes reverted values', async () => {
        await updateSingleSelector(Host.ChatGPT, 'inputP', '#new-prompt p');
        const overrides = await getSelectorOverrides();
        expect(overrides[Host.ChatGPT]).toEqual({ inputP: '#new-prompt p' });
        expect(countCustomizedFields(Host.ChatGPT, overrides)).toBe(1);

        const resolved = await getResolvedSelectors(Host.ChatGPT);
        expect(resolved.inputP).toBe('#new-prompt p');
        expect(resolved.composingBtn).toEqual(DEFAULT_SELECTORS[Host.ChatGPT].composingBtn);

        await resetSelectorField(Host.ChatGPT, 'inputP');
        const cleared = await getSelectorOverrides();
        expect(cleared[Host.ChatGPT]).toBeUndefined();
    });

    it('supports fallback selector arrays and provider reset', async () => {
        const customFallbacks = ['[data-testid="new-input"]', '.ProseMirror'];
        await saveProviderSelectors(Host.Claude, {
            ...DEFAULT_SELECTORS[Host.Claude],
            input: customFallbacks,
        });

        const resolved = await getResolvedSelectors(Host.Claude);
        expect(resolved.input).toEqual(customFallbacks);

        await resetProviderSelectors(Host.Claude);
        const afterReset = await getResolvedSelectors(Host.Claude);
        expect(afterReset).toEqual(DEFAULT_SELECTORS[Host.Claude]);
    });

    it('exports and imports validated overrides JSON', async () => {
        await updateSingleSelector(Host.Gemini, 'composingBtn', 'button.send-new');
        const json = await exportAllOverrides();

        storageData = {};
        const imported = await importOverrides(json);
        expect(imported[Host.Gemini]).toEqual({ composingBtn: 'button.send-new' });
        expect(storageData[SELECTOR_STORAGE_KEY]).toEqual({
            [Host.Gemini]: { composingBtn: 'button.send-new' },
        });
    });

    it('rejects invalid host or invalid CSS syntax during import', async () => {
        await expect(
            importOverrides(JSON.stringify({ 'evil.example.com': { input: '#a' } }))
        ).rejects.toThrow(/Unsupported host/);

        await expect(
            importOverrides(JSON.stringify({ [Host.ChatGPT]: { input: 'div[bad==' } }))
        ).rejects.toThrow(/Invalid CSS selector/);
    });
});
