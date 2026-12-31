/**
 * Symmetric, pure HTML entity encoding/decoding and safe Markdown/text -> HTML helpers.
 * Zero external dependencies; safe in browsers, MV3 content scripts, and jsdom.
 */

const NAMED_HTML_ENTITIES: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: '\u00A0',
    ndash: '\u2013',
    mdash: '\u2014',
    lsquo: '\u2018',
    rsquo: '\u2019',
    ldquo: '\u201C',
    rdquo: '\u201D',
    hellip: '\u2026',
    copy: '\u00A9',
    reg: '\u00AE',
    trade: '\u2122',
    bull: '\u2022',
    middot: '\u00B7',
    times: '\u00D7',
    divide: '\u00F7',
    plusmn: '\u00B1',
    laquo: '\u00AB',
    raquo: '\u00BB',
    larr: '\u2190',
    rarr: '\u2192',
    uarr: '\u2191',
    darr: '\u2193',
    harr: '\u2194',
};

const ZERO_WIDTH_REGEX = /[\u200B\u200C\u200D\uFEFF]/g;
const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/**
 * Escape HTML special characters so untrusted text is safe inside HTML text nodes and attributes.
 */
export function encodeHtmlEntities(text: string): string {
    if (!text) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Single-pass HTML entity decoder (named + decimal + hex numeric references).
 * Does not double-unescape sequences like "&amp;lt;" -> "<".
 */
export function decodeHtmlEntities(input: string): string {
    if (!input || !input.includes('&')) return input || '';

    return input.replace(
        /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]+));/g,
        (match, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
            if (hex !== undefined) {
                const codePoint = parseInt(hex, 16);
                if (codePoint >= 0 && codePoint <= 0x10ffff) {
                    try {
                        return String.fromCodePoint(codePoint);
                    } catch {
                        return match;
                    }
                }
                return match;
            }
            if (dec !== undefined) {
                const codePoint = parseInt(dec, 10);
                if (codePoint >= 0 && codePoint <= 0x10ffff) {
                    try {
                        return String.fromCodePoint(codePoint);
                    } catch {
                        return match;
                    }
                }
                return match;
            }
            if (name !== undefined) {
                const key = name.toLowerCase();
                if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, key)) {
                    return NAMED_HTML_ENTITIES[key];
                }
            }
            return match;
        }
    );
}

/**
 * Remove zero-width & control characters and normalize NBSP / CRLF line endings.
 */
export function normalizeUnicodeWhitespace(
    text: string,
    options: { preserveNewlines?: boolean } = {}
): string {
    if (!text) return '';
    const { preserveNewlines = true } = options;
    let out = text
        .replace(ZERO_WIDTH_REGEX, '')
        .replace(CONTROL_CHAR_REGEX, '')
        .replace(/\u00A0/g, ' ')
        .replace(/\r\n|\r/g, '\n');

    if (!preserveNewlines) {
        out = out.replace(/\s+/g, ' ').trim();
    }
    return out;
}

/**
 * Validate and normalize an anchor href, rejecting unsafe schemes (javascript:, vbscript:, data:text/html).
 */
export function sanitizeHref(rawHref: string | null | undefined): string | null {
    if (!rawHref) return null;
    const trimmed = rawHref.trim();
    if (!trimmed) return null;

    const lower = trimmed.replace(/\s+/g, '').toLowerCase();
    if (
        lower.startsWith('javascript:') ||
        lower.startsWith('vbscript:') ||
        lower.startsWith('data:text/html')
    ) {
        return null;
    }

    if (
        lower.startsWith('http://') ||
        lower.startsWith('https://') ||
        lower.startsWith('mailto:') ||
        lower.startsWith('tel:') ||
        trimmed.startsWith('#') ||
        trimmed.startsWith('/') ||
        trimmed.startsWith('./') ||
        trimmed.startsWith('../')
    ) {
        return trimmed;
    }

    // Bare domain or relative path without dangerous scheme
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(lower)) {
        return trimmed;
    }

    return null;
}

/**
 * Validate and normalize an image src URL.
 * Allows http(s), relative paths, blob:, and safe raster data:image/* URIs.
 * Rejects javascript:, vbscript:, data:text/html, and SVG data URIs.
 */
export function sanitizeImageSrc(rawSrc: string | null | undefined): string | null {
    if (!rawSrc) return null;
    const trimmed = rawSrc.trim();
    if (!trimmed) return null;

    const lower = trimmed.replace(/\s+/g, '').toLowerCase();
    if (
        lower.startsWith('javascript:') ||
        lower.startsWith('vbscript:') ||
        lower.startsWith('data:text/html') ||
        lower.startsWith('data:image/svg+xml')
    ) {
        return null;
    }

    if (
        lower.startsWith('http://') ||
        lower.startsWith('https://') ||
        lower.startsWith('blob:') ||
        /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|bmp|ico);/i.test(lower) ||
        trimmed.startsWith('/') ||
        trimmed.startsWith('./') ||
        trimmed.startsWith('../')
    ) {
        return trimmed;
    }

    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(lower)) {
        return trimmed;
    }

    return null;
}

/**
 * Pick the best URL candidate from a responsive srcset attribute (largest width/density descriptor).
 */
export function pickBestSrcsetUrl(srcset: string | null | undefined): string | null {
    if (!srcset) return null;
    const entries = srcset
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
            const tokens = part.split(/\s+/);
            const url = tokens[0] || '';
            const desc = tokens[1] || '';
            let score = 1;
            const wMatch = desc.match(/^(\d+)w$/i);
            const xMatch = desc.match(/^(\d+(?:\.\d+)?)x$/i);
            if (wMatch) score = Number(wMatch[1]);
            else if (xMatch) score = Number(xMatch[1]) * 1000;
            return { url, score };
        })
        .filter((e) => Boolean(e.url));

    if (entries.length === 0) return null;
    entries.sort((a, b) => b.score - a.score);
    return entries[0].url;
}

/**
 * Safely encode plain multiline text into semantic HTML paragraphs/lines.
 */
export function encodePlainTextToHtml(
    text: string,
    options: { wrapper?: 'div' | 'p'; preserveBlankLines?: boolean } = {}
): string {
    if (!text) return '';
    const wrapper = options.wrapper ?? 'p';
    const preserveBlankLines = options.preserveBlankLines ?? false;
    const normalized = normalizeUnicodeWhitespace(text, { preserveNewlines: true });
    const lines = normalized.split('\n');

    if (wrapper === 'div') {
        return lines
            .map((line) => (line.length > 0 ? `<div>${encodeHtmlEntities(line)}</div>` : '<div><br></div>'))
            .join('');
    }

    return lines
        .map((line) => {
            if (line.length > 0) return `<p>${encodeHtmlEntities(line)}</p>`;
            return preserveBlankLines ? '<p><br></p>' : '';
        })
        .filter(Boolean)
        .join('');
}

function splitMarkdownTableRow(rowLine: string): string[] {
    let trimmed = rowLine.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

    const cells: string[] = [];
    let current = '';
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === '\\' && trimmed[i + 1] === '|') {
            current += '|';
            i += 1;
            continue;
        }
        if (ch === '|') {
            cells.push(current.trim());
            current = '';
            continue;
        }
        current += ch;
    }
    cells.push(current.trim());
    return cells;
}

function isTableSeparatorLine(line: string): boolean {
    const trimmed = line.trim();
    if (!trimmed.includes('|') && !trimmed.includes('-')) return false;
    const cells = splitMarkdownTableRow(trimmed);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c.trim()));
}

function encodeInlineMarkdownToHtml(text: string): string {
    if (!text) return '';
    // Protect inline code spans first
    const placeholders: string[] = [];
    const stash = (html: string): string => {
        const token = `\u0000BC_INLINE_${placeholders.length}\u0000`;
        placeholders.push(html);
        return token;
    };

    let work = text.replace(/(`+)([^`]|[\s\S]*?)\1/g, (_m, _ticks: string, code: string) => {
        return stash(`<code>${encodeHtmlEntities(code)}</code>`);
    });

    // Escape remaining HTML text
    work = encodeHtmlEntities(work);

    // Preserve explicit <br> breaks inside table cells
    work = work.replace(/&lt;br\s*\/?&gt;/gi, '<br>');

    // Inline images ![alt](url "optional title") — MUST run before links
    work = work.replace(
        /!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g,
        (_full, alt: string, url: string, title?: string) => {
            const decodedUrl = decodeHtmlEntities(url);
            const safeSrc = sanitizeImageSrc(decodedUrl);
            if (!safeSrc) return alt;
            const titleAttr = title ? ` title="${title}"` : '';
            return stash(`<img src="${encodeHtmlEntities(safeSrc)}" alt="${alt}"${titleAttr}>`);
        }
    );

    // Inline links [label](url)
    work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label: string, url: string) => {
        const decodedUrl = decodeHtmlEntities(url);
        const safeUrl = sanitizeHref(decodedUrl);
        if (!safeUrl) return label;
        return stash(`<a href="${encodeHtmlEntities(safeUrl)}">${label}</a>`);
    });

    // Bold, strikethrough, italic
    work = work.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    work = work.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    work = work.replace(/(?<![\w*])_([^_\n]+)_(?![\w*])/g, '<em>$1</em>');
    work = work.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');

    // Restore placeholders
    work = work.replace(/\u0000BC_INLINE_(\d+)\u0000/g, (_m, idx: string) => placeholders[Number(idx)] ?? '');
    return work;
}

/**
 * Lightweight, safe Markdown -> HTML encoder supporting headings, fenced code blocks,
 * blockquotes, lists/task lists, horizontal rules, GFM tables, and safe inline formatting.
 * Used for safe HTML rendering and encoder <-> decoder round-trip testing.
 */
export function encodeMarkdownToSafeHtml(markdown: string): string {
    if (!markdown) return '';
    const lines = normalizeUnicodeWhitespace(markdown, { preserveNewlines: true }).split('\n');
    const out: string[] = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
            i += 1;
            continue;
        }

        // Fenced code block
        const fenceMatch = line.match(/^(`{3,}|~{3,})([^\n]*)$/);
        if (fenceMatch) {
            const fenceChar = fenceMatch[1][0];
            const fenceLen = fenceMatch[1].length;
            const lang = fenceMatch[2].trim().split(/\s+/)[0] || 'text';
            const closeRegex = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
            const codeLines: string[] = [];
            i += 1;
            while (i < lines.length && !closeRegex.test(lines[i])) {
                codeLines.push(lines[i]);
                i += 1;
            }
            if (i < lines.length) i += 1; // skip closing fence
            const langClass = lang ? ` class="language-${encodeHtmlEntities(lang)}"` : '';
            out.push(`<pre><code${langClass}>${encodeHtmlEntities(codeLines.join('\n'))}</code></pre>`);
            continue;
        }

        // Horizontal rule
        if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
            out.push('<hr>');
            i += 1;
            continue;
        }

        // ATX Heading
        const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
        if (headingMatch) {
            const level = headingMatch[1].length;
            const content = headingMatch[2].replace(/\s+#+\s*$/, '');
            out.push(`<h${level}>${encodeInlineMarkdownToHtml(content)}</h${level}>`);
            i += 1;
            continue;
        }

        // Blockquote
        if (/^>\s?/.test(line)) {
            const quoteLines: string[] = [];
            while (i < lines.length && /^>\s?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^>\s?/, ''));
                i += 1;
            }
            out.push(`<blockquote>${encodeMarkdownToSafeHtml(quoteLines.join('\n'))}</blockquote>`);
            continue;
        }

        // GFM Table
        if (
            line.includes('|') &&
            i + 1 < lines.length &&
            isTableSeparatorLine(lines[i + 1])
        ) {
            const headers = splitMarkdownTableRow(line);
            const aligns = splitMarkdownTableRow(lines[i + 1]).map((cell) => {
                const c = cell.trim();
                if (c.startsWith(':') && c.endsWith(':')) return 'center';
                if (c.endsWith(':')) return 'right';
                if (c.startsWith(':')) return 'left';
                return '';
            });
            i += 2;
            const bodyRows: string[][] = [];
            while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
                bodyRows.push(splitMarkdownTableRow(lines[i]));
                i += 1;
            }
            const thead = `<thead><tr>${headers
                .map((h, idx) => {
                    const align = aligns[idx] ? ` style="text-align: ${aligns[idx]}"` : '';
                    return `<th${align}>${encodeInlineMarkdownToHtml(h)}</th>`;
                })
                .join('')}</tr></thead>`;
            const tbody = `<tbody>${bodyRows
                .map(
                    (row) =>
                        `<tr>${headers
                            .map((_h, idx) => {
                                const align = aligns[idx] ? ` style="text-align: ${aligns[idx]}"` : '';
                                return `<td${align}>${encodeInlineMarkdownToHtml(row[idx] ?? '')}</td>`;
                            })
                            .join('')}</tr>`
                )
                .join('')}</tbody>`;
            out.push(`<table>${thead}${tbody}</table>`);
            continue;
        }

        // Unordered / Ordered / Task list
        const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (listMatch) {
            const isOrdered = /\d+\./.test(listMatch[2]);
            const tag = isOrdered ? 'ol' : 'ul';
            const items: string[] = [];
            while (i < lines.length) {
                const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
                if (!m || /\d+\./.test(m[2]) !== isOrdered) break;
                const taskMatch = m[3].match(/^\[([ xX])\]\s+(.*)$/);
                if (taskMatch) {
                    const checked = taskMatch[1].toLowerCase() === 'x' ? ' checked' : '';
                    items.push(
                        `<li><input type="checkbox"${checked} disabled> ${encodeInlineMarkdownToHtml(taskMatch[2])}</li>`
                    );
                } else {
                    items.push(`<li>${encodeInlineMarkdownToHtml(m[3])}</li>`);
                }
                i += 1;
            }
            out.push(`<${tag}>${items.join('')}</${tag}>`);
            continue;
        }

        // Paragraph
        const paraLines: string[] = [];
        while (
            i < lines.length &&
            lines[i].trim() &&
            !/^(`{3,}|~{3,})/.test(lines[i]) &&
            !/^(#{1,6})\s+/.test(lines[i]) &&
            !/^>\s?/.test(lines[i]) &&
            !/^(?:---|\*\*\*|___)\s*$/.test(lines[i].trim()) &&
            !/^(\s*)([-*+]|\d+\.)\s+/.test(lines[i]) &&
            !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
        ) {
            paraLines.push(lines[i].trim());
            i += 1;
        }
        if (paraLines.length > 0) {
            out.push(`<p>${encodeInlineMarkdownToHtml(paraLines.join(' '))}</p>`);
        }
    }

    return out.join('\n');
}
