// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
    decodeHtmlEntities,
    encodeHtmlEntities,
    encodeMarkdownToSafeHtml,
    encodePlainTextToHtml,
    normalizeUnicodeWhitespace,
    pickBestSrcsetUrl,
    sanitizeHref,
    sanitizeImageSrc,
} from '../html-codec';
import { DecoderMarkdown } from '../decoder-markdown';
import { DecoderPlain } from '../decoder-plain';

describe('html-codec', () => {
    it('round-trips HTML entities without double-unescaping', () => {
        const original = `<div data-x="1">A & B 'single'</div>`;
        const encoded = encodeHtmlEntities(original);
        expect(encoded).toBe('&lt;div data-x=&quot;1&quot;&gt;A &amp; B &#39;single&#39;&lt;/div&gt;');
        expect(decodeHtmlEntities(encoded)).toBe(original);
        // Must NOT double-decode &amp;lt; into <
        expect(decodeHtmlEntities('&amp;lt;')).toBe('&lt;');
    });

    it('decodes decimal, hex, and emoji numeric references', () => {
        expect(decodeHtmlEntities('&#65; &#x42; &#x1F680; &mdash; &copy;')).toBe('A B 🚀 — ©');
    });

    it('normalizes zero-width characters, control chars, NBSP, and CRLF', () => {
        expect(normalizeUnicodeWhitespace('a\u200B\uFEFFb\u00A0c\r\nd\re')).toBe('ab c\nd\ne');
        expect(normalizeUnicodeWhitespace('a  \n  b', { preserveNewlines: false })).toBe('a b');
    });

    it('sanitizes dangerous href schemes while allowing safe URLs', () => {
        expect(sanitizeHref('https://example.com/path?a=1')).toBe('https://example.com/path?a=1');
        expect(sanitizeHref('mailto:dev@example.com')).toBe('mailto:dev@example.com');
        expect(sanitizeHref('/relative/path')).toBe('/relative/path');
        expect(sanitizeHref('#section-1')).toBe('#section-1');
        expect(sanitizeHref('javascript:alert(1)')).toBeNull();
        expect(sanitizeHref('JaVaScRiPt:void(0)')).toBeNull();
        expect(sanitizeHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    });

    it('encodes plain text to safe HTML and decodes back cleanly', async () => {
        const input = 'Line 1 <script>\nLine 2 & "quotes"';
        const html = encodePlainTextToHtml(input);
        expect(html).not.toContain('<script>');

        const container = document.createElement('div');
        container.innerHTML = html;
        const decoded = await new DecoderPlain().decode(container);
        expect(decoded).toBe('Line 1 <script>\n\nLine 2 & "quotes"');
    });

    it('round-trips markdown -> safe HTML -> DecoderMarkdown cleanly', async () => {
        const md = [
            '## Architecture',
            '',
            'Use **safe** `encodeHtmlEntities()` with [Docs](https://example.com).',
            '',
            '- [x] Normalized DOM',
            '- [ ] More tests',
            '',
            '```typescript',
            'const x = a < b && c > d;',
            '```',
            '',
            '| Col A | Col B |',
            '| :--- | ---: |',
            '| `a \\| b` | 42 |',
        ].join('\n');

        const safeHtml = encodeMarkdownToSafeHtml(md);
        const container = document.createElement('div');
        container.innerHTML = safeHtml;

        const roundTripped = await new DecoderMarkdown().decode(container);
        expect(roundTripped).toContain('## Architecture');
        expect(roundTripped).toContain('**safe**');
        expect(roundTripped).toContain('`encodeHtmlEntities()`');
        expect(roundTripped).toContain('[Docs](https://example.com)');
        expect(roundTripped).toContain('- [x] Normalized DOM');
        expect(roundTripped).toContain('- [ ] More tests');
        expect(roundTripped).toContain('```typescript\nconst x = a < b && c > d;\n```');
        expect(roundTripped).toContain('| `a \\| b` | 42 |');
    });

    it('sanitizes image src URLs, picks best srcset candidate, and round-trips markdown images', async () => {
        expect(sanitizeImageSrc('https://example.com/a.png')).toBe('https://example.com/a.png');
        expect(sanitizeImageSrc('blob:https://chatgpt.com/123')).toBe('blob:https://chatgpt.com/123');
        expect(sanitizeImageSrc('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
        expect(sanitizeImageSrc('data:image/svg+xml,<svg onload=alert(1)>')).toBeNull();
        expect(sanitizeImageSrc('javascript:alert(1)')).toBeNull();

        expect(pickBestSrcsetUrl('a-1x.png 1x, a-2x.png 2x')).toBe('a-2x.png');
        expect(pickBestSrcsetUrl('w400.webp 400w, w1200.webp 1200w, w800.webp 800w')).toBe('w1200.webp');

        const md = 'Diagram:\n\n![System Architecture](https://example.com/arch.png "Overview")';
        const html = encodeMarkdownToSafeHtml(md);
        expect(html).toContain('<img src="https://example.com/arch.png" alt="System Architecture" title="Overview">');

        const container = document.createElement('div');
        container.innerHTML = html;
        const decoded = await new DecoderMarkdown().decode(container);
        expect(decoded).toContain('![System Architecture](https://example.com/arch.png "Overview")');
    });
});
