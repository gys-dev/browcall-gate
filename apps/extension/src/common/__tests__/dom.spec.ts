// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureStatusOverlay, showOverlay, updateStatus } from '../dom';

describe('dom overlay lifecycle', () => {
    beforeEach(() => {
        document.head.innerHTML = '';
        document.body.innerHTML = '';
        document.getElementById('contentAppStatus')?.remove();
        document.getElementById('browcall-hud-style')?.remove();
        (globalThis as any).chrome = {
            runtime: {
                getURL: vi.fn((p: string) => `chrome-extension://test/${p}`),
            },
        };
    });

    it('does not warn or throw when showOverlay(false) runs before overlay exists', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        showOverlay(false);
        expect(warnSpy).not.toHaveBeenCalled();
        expect(document.getElementById('contentAppStatus')).toBeNull();
        warnSpy.mockRestore();
    });

    it('creates overlay idempotently when showOverlay(true) runs and avoids duplicates', () => {
        showOverlay(true);
        showOverlay(true);
        const overlays = document.querySelectorAll('#contentAppStatus');
        const styles = document.querySelectorAll('#browcall-hud-style');
        expect(overlays.length).toBe(1);
        expect(styles.length).toBe(1);
        expect((overlays[0] as HTMLElement).style.display).toBe('block');
    });

    it('recovers overlay if removed by SPA hydration and updates status values', () => {
        const el = ensureStatusOverlay();
        expect(el).not.toBeNull();
        el!.remove();

        showOverlay(true);
        updateStatus(null, 8766, 8765, 'connected');

        const recovered = document.getElementById('contentAppStatus') as HTMLElement;
        expect(recovered).not.toBeNull();
        expect(recovered.querySelector('#portValue')?.textContent).toBe('8766');
        expect(recovered.querySelector('#sockValue')?.textContent).toBe('8765');
        expect(recovered.querySelector('#statusColumn')?.textContent).toBe('CONNECTED');
    });
});
