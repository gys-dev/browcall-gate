// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
    computeSignatureSync,
    PromptStreamWorkerClient,
    splitTextIntoLineAwareChunks,
} from '../prompt-stream-worker';

describe('PromptStreamWorkerClient', () => {
    it('splits large text along line boundaries and computes whitespace-insensitive signature', () => {
        const text = Array.from({ length: 120 }, (_, i) => `Paragraph line ${i} with content`).join('\n');
        const chunks = splitTextIntoLineAwareChunks(text, 500);

        expect(chunks.length).toBeGreaterThan(3);
        expect(chunks.join('')).toBe(text);
        for (let i = 0; i < chunks.length - 1; i++) {
            expect(chunks[i].endsWith('\n')).toBe(true);
        }

        const sigA = computeSignatureSync('Hello\n\nWorld\t!');
        const sigB = computeSignatureSync('HelloWorld!');
        expect(sigA).toEqual(sigB);
    });

    it('uses Web Worker when available and falls back cleanly when CSP blocks Worker', async () => {
        // 1) Fallback path (jsdom has no Worker)
        const fallbackClient = new PromptStreamWorkerClient();
        const hugeText = Array.from({ length: 200 }, (_, i) => `Item ${i}: context line`).join('\n');
        const assembledFallback = await fallbackClient.assembleStream([
            hugeText.slice(0, 1500),
            hugeText.slice(1500),
        ], 1000);
        expect(assembledFallback.usedWebWorker).toBe(false);
        expect(assembledFallback.text).toBe(hugeText);
        expect(assembledFallback.chunks.join('')).toBe(hugeText);
        expect(assembledFallback.signature).toEqual(computeSignatureSync(hugeText));

        // 2) Mocked Web Worker path
        const origWorker = (globalThis as any).Worker;
        const origCreateObjectUrl = URL.createObjectURL;
        const origRevokeObjectUrl = URL.revokeObjectURL;

        class MockWorker {
            onmessage: ((ev: MessageEvent) => void) | null = null;
            onerror: (() => void) | null = null;
            postMessage = vi.fn((msg: any) => {
                const raw = msg.op === 'assemble' ? msg.rawChunks.join('') : msg.text;
                const result =
                    msg.op === 'signature'
                        ? computeSignatureSync(raw)
                        : {
                              text: raw,
                              chunks: splitTextIntoLineAwareChunks(raw, msg.maxChunkChars),
                              signature: computeSignatureSync(raw),
                          };
                queueMicrotask(() => {
                    this.onmessage?.({ data: { id: msg.id, ok: true, result } } as MessageEvent);
                });
            });
            terminate = vi.fn();
        }

        try {
            (globalThis as any).Worker = MockWorker;
            URL.createObjectURL = vi.fn(() => 'blob:mock-worker');
            URL.revokeObjectURL = vi.fn();

            const workerClient = new PromptStreamWorkerClient();
            const prepared = await workerClient.prepareChunks(hugeText, 1000);
            expect(prepared.usedWebWorker).toBe(true);
            expect(prepared.chunks.join('')).toBe(hugeText);
            expect(prepared.signature).toEqual(computeSignatureSync(hugeText));
            workerClient.destroy();
        } finally {
            (globalThis as any).Worker = origWorker;
            URL.createObjectURL = origCreateObjectUrl;
            URL.revokeObjectURL = origRevokeObjectUrl;
        }
    });
});
