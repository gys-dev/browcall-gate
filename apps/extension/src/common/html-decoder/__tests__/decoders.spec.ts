// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { decodeResponseElement } from '../../../content/shared/response-decoder';
import { extractStableStreamingMarkdown } from '../../../content/shared/stream-prefix';
import { HTML_DATASET, STREAMING_HTML_SNAPSHOTS } from './fixtures/html-dataset';

describe('HTML decoder dataset suite', () => {
    for (const tc of HTML_DATASET) {
        it(`[${tc.category}] ${tc.id}: ${tc.description}`, async () => {
            const wrapper = document.createElement('div');
            wrapper.innerHTML = tc.html;
            const snapshotBefore = wrapper.innerHTML;

            const result = await decodeResponseElement(
                wrapper,
                tc.format,
                tc.ignoreSelector || '',
                false,
                { host: tc.host, profile: 'claude-code' }
            );

            // Purity invariant: decoder must NEVER mutate caller's DOM element
            expect(wrapper.innerHTML).toBe(snapshotBefore);

            if (tc.mustContain) {
                for (const expected of tc.mustContain) {
                    expect(result.text, `Expected output to contain ${JSON.stringify(expected)}\nGot:\n${result.text}`).toContain(expected);
                }
            }

            if (tc.mustNotContain) {
                for (const forbidden of tc.mustNotContain) {
                    expect(result.text, `Expected output NOT to contain ${JSON.stringify(forbidden)}\nGot:\n${result.text}`).not.toContain(forbidden);
                }
            }

            if (tc.exactJson !== undefined) {
                expect(JSON.parse(result.text)).toEqual(tc.exactJson);
            }

            if (tc.minCitations !== undefined) {
                expect(result.citations.length).toBeGreaterThanOrEqual(tc.minCitations);
            }
        });
    }

    it('maintains monotonic prefix stability across progressive streaming HTML snapshots', async () => {
        let prev = '';
        for (const html of STREAMING_HTML_SNAPSHOTS) {
            const el = document.createElement('div');
            el.innerHTML = html;
            const { text } = await decodeResponseElement(el, 'markdown', '', false, {
                profile: 'claude-code',
            });
            if (prev) {
                expect(
                    text.startsWith(prev),
                    `Streaming prefix diverged:\nPREV: ${JSON.stringify(prev)}\nNEXT: ${JSON.stringify(text)}`
                ).toBe(true);
            }
            prev = text;
        }
    });

    it('handles null element and image outputFormat gracefully', async () => {
        expect(await decodeResponseElement(null, 'markdown')).toEqual({ text: '', citations: [] });

        const imgWrap = document.createElement('div');
        imgWrap.innerHTML = '<img src="https://example.com/pic.png" alt="test">';
        expect(await decodeResponseElement(imgWrap, 'image')).toEqual({
            text: 'https://example.com/pic.png',
            citations: [],
        });
    });

    it('ignores invalid CSS rules inside ignoreSelector without throwing', async () => {
        const el = document.createElement('div');
        el.innerHTML = '<p>Keep</p><div class="drop">Drop</div>';
        const res = await decodeResponseElement(el, 'markdown', ':::invalid, .drop');
        expect(res.text).toBe('Keep');
    });

    it('holds back streaming trailing block (code, table, or partial link) so deltas never slice mid-word', () => {
        // Streaming inside a fenced code block -> hold back code block, keep preceding prose
        expect(
            extractStableStreamingMarkdown('Intro text.\n\n```tsx\nconst res = await\n```')
        ).toBe('Intro text.');

        // Next block starts after code block -> code block is now stable and emitted intact
        expect(
            extractStableStreamingMarkdown('Intro text.\n\n```tsx\nconst res = await fetch();\n```\n\nDone.')
        ).toBe('Intro text.\n\n```tsx\nconst res = await fetch();\n```');

        // Streaming inside a GFM table -> hold back table until next block starts
        expect(
            extractStableStreamingMarkdown('API Docs:\n\n| Property | Example |\n| --- | --- |')
        ).toBe('API Docs:');

        // Streaming a bare Source: URL that will expand into [John Weatherby Photography](url)
        expect(
            extractStableStreamingMarkdown('Caption.\n\nSource: https://weatherbystudios.com/galleries')
        ).toBe('Caption.');
    });
});
