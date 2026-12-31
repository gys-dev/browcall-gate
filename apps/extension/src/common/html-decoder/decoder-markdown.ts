import TurnDown from 'turndown';
import { strikethrough } from 'turndown-plugin-gfm';
import { DecodeCitation, DecodedOutput, Decoder, DecoderOptions } from './base';
import { normalizeResponseDom } from './dom-normalizer';
import { normalizeUnicodeWhitespace, sanitizeHref, sanitizeImageSrc } from './html-codec';

function computeFence(codeText: string): string {
    const matches = codeText.match(/`+/g);
    const maxRun = matches ? matches.reduce((m, s) => Math.max(m, s.length), 0) : 0;
    const len = Math.max(3, maxRun + 1);
    return '`'.repeat(len);
}

function escapeTablePipes(text: string): string {
    // Escape literal '|' everywhere inside a table cell (even inside inline code spans)
    // because GFM table lexers (including marked.lexer used by Claude Code) split rows
    // on '|' before evaluating inline code spans.
    return text.replace(/\\?\|/g, '\\|');
}

function extractCellAlign(cell: Element): 'left' | 'center' | 'right' | '' {
    const alignAttr = (cell.getAttribute('align') || '').trim().toLowerCase();
    if (alignAttr === 'left' || alignAttr === 'center' || alignAttr === 'right') {
        return alignAttr;
    }
    const dAlign = (cell.getAttribute('data-d-align') || '').trim().toLowerCase();
    if (dAlign === 'end') return 'right';
    if (dAlign === 'center') return 'center';
    if (dAlign === 'start') return 'left';
    const style = (cell.getAttribute('style') || '').toLowerCase();
    const match = style.match(/text-align\s*:\s*(left|center|right)/);
    if (match) {
        return match[1] as 'left' | 'center' | 'right';
    }
    return '';
}

function alignSeparator(align: 'left' | 'center' | 'right' | ''): string {
    if (align === 'center') return ':---:';
    if (align === 'right') return '---:';
    if (align === 'left') return ':---';
    return '---';
}

function createTurndownService(options: DecoderOptions = {}): TurnDown {
    const defaultLang = options.defaultCodeLanguage || 'text';
    const tableCellNewlineMode = options.tableCellNewlineMode || 'br';

    const service = new TurnDown({
        headingStyle: 'atx',
        hr: '---',
        bulletListMarker: '-',
        codeBlockStyle: 'fenced',
        fence: '```',
        emDelimiter: '_',
        strongDelimiter: '**',
        linkStyle: 'inlined',
        blankReplacement: () => '\n\n',
    });

    // Use GFM strikethrough (we replace tables, taskListItems, and code blocks with stricter rules)
    service.use(strikethrough);

    // 1. Pass canonicalized math & citation nodes through untouched (no escaping $, \, _, ^, [, ])
    service.addRule('canonicalMath', {
        filter: (node) =>
            node.nodeType === 1 && (node as Element).hasAttribute('data-bc-math'),
        replacement: (_content, node) => {
            const el = node as Element;
            const isDisplay = el.getAttribute('data-bc-math') === 'display';
            const tex = (el.getAttribute('data-bc-math-tex') || '').trim();
            if (tex) {
                return isDisplay ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
            }
            const raw = (el.textContent || '').trim();
            if (!raw) return '';
            return isDisplay ? `\n\n${raw}\n\n` : raw;
        },
    });

    service.addRule('canonicalCitation', {
        filter: (node) =>
            node.nodeType === 1 && (node as Element).hasAttribute('data-bc-citation'),
        replacement: (_content, node) => {
            const idx = (node as Element).getAttribute('data-bc-citation');
            return idx ? ` [${idx}]` : '';
        },
    });

    // 2. Canonicalized & generic <pre> fenced code blocks (always explicit language, dynamic fence)
    service.addRule('fencedCodeBlock', {
        filter: (node) => node.nodeName === 'PRE',
        replacement: (_content, node) => {
            const el = node as Element;
            const codeEl = el.querySelector('code');
            const rawLang =
                el.getAttribute('data-bc-lang') ||
                (codeEl?.getAttribute('class') || '').match(/(?:^|\s)(?:language|lang)-([a-zA-Z0-9+#._-]+)/i)?.[1] ||
                defaultLang;
            const lang = rawLang.trim().toLowerCase() || defaultLang;

            const rawText = codeEl ? codeEl.textContent || '' : el.textContent || '';
            const normalizedText = normalizeUnicodeWhitespace(rawText, { preserveNewlines: true })
                .replace(/^\n/, '')
                .replace(/\n$/, '');
            const fence = computeFence(normalizedText);

            return `\n\n${fence}${lang}\n${normalizedText}\n${fence}\n\n`;
        },
    });

    // 3. Inline <code> (dynamic backtick delimiter if content contains backticks)
    service.addRule('safeInlineCode', {
        filter: (node) => node.nodeName === 'CODE' && node.parentNode?.nodeName !== 'PRE',
        replacement: (_content, node) => {
            const raw = normalizeUnicodeWhitespace(node.textContent || '', { preserveNewlines: false });
            if (!raw) return '';
            const matches = raw.match(/`+/g);
            const maxRun = matches ? matches.reduce((m, s) => Math.max(m, s.length), 0) : 0;
            const delim = '`'.repeat(maxRun + 1);
            const needsPad = raw.startsWith('`') || raw.endsWith('`') || (raw.startsWith(' ') && raw.endsWith(' ') && raw.trim().length > 0);
            return needsPad ? `${delim} ${raw} ${delim}` : `${delim}${raw}${delim}`;
        },
    });

    // 4. Clean single-space list items & task lists (no "*   " or whitespace-only blank lines)
    service.addRule('cleanListItem', {
        filter: 'li',
        replacement: (content, node) => {
            const el = node as Element;
            const parent = el.parentElement;

            // Detect task list checkbox
            const checkbox = el.querySelector(':scope > input[type="checkbox"]') as HTMLInputElement | null;
            const taskPrefix = checkbox
                ? checkbox.hasAttribute('checked') || checkbox.checked
                    ? '[x] '
                    : '[ ] '
                : '';

            let prefix = '- ';
            if (parent && parent.nodeName === 'OL') {
                const startAttr = parent.getAttribute('start');
                const start = startAttr ? parseInt(startAttr, 10) : 1;
                const siblings = Array.from(parent.children).filter((c) => c.nodeName === 'LI');
                const idx = Math.max(0, siblings.indexOf(el));
                const num = (Number.isFinite(start) ? start : 1) + idx;
                prefix = `${num}. `;
            }

            // Trim trailing spaces and avoid empty lines inside the item
            let body = content
                .replace(/^\n+/, '')
                .replace(/\n+$/, '')
                .replace(/^[ \t]+$/gm, '');

            // Strip any stray leading whitespace introduced after checkbox removal
            if (taskPrefix) {
                body = body.replace(/^\s+/, '');
            }

            // Indent continuation lines cleanly by 2 spaces (matches CommonMark/marked reliably)
            const indent = ' '.repeat(Math.min(prefix.length, 2) === 2 ? 2 : 3);
            if (parent?.nodeName === 'OL') {
                const olIndent = ' '.repeat(prefix.length);
                body = body.replace(/\n/g, `\n${olIndent}`);
            } else {
                body = body.replace(/\n/g, `\n${indent}`);
            }

            const hasNextSibling = Boolean(el.nextElementSibling);
            return `${prefix}${taskPrefix}${body}${hasNextSibling ? '\n' : ''}`;
        },
    });

    // 5. Strip checkbox input elements already handled by cleanListItem
    service.addRule('taskCheckbox', {
        filter: (node) =>
            node.nodeName === 'INPUT' && (node as Element).getAttribute('type') === 'checkbox',
        replacement: () => '',
    });

    // 6. GFM-safe table rule (no raw newlines in cells, escaped pipes everywhere, padded columns)
    service.addRule('gfmTable', {
        filter: 'table',
        replacement: (_content, node) => {
            const table = node as Element;
            const theadRow = table.querySelector(':scope > thead > tr');
            const allRows = Array.from(table.querySelectorAll('tr')).filter(
                (tr) => tr.closest('table') === table
            );
            if (allRows.length === 0) return '';

            const headerRow = theadRow || allRows[0];
            const bodyRows = allRows.filter((tr) => tr !== headerRow);

            const renderRowCells = (tr: Element): { cells: string[]; aligns: Array<'left' | 'center' | 'right' | ''> } => {
                const cellEls = Array.from(tr.children).filter(
                    (c) => c.tagName === 'TH' || c.tagName === 'TD'
                );
                const cells: string[] = [];
                const aligns: Array<'left' | 'center' | 'right' | ''> = [];

                for (const cell of cellEls) {
                    const cellHtml = cell.innerHTML;
                    // Convert inner HTML through a clean inline-aware pass
                    let rendered = service.turndown(cellHtml);
                    rendered = normalizeUnicodeWhitespace(rendered, { preserveNewlines: true });
                    // Never allow raw newlines inside a GFM table row
                    const sep = tableCellNewlineMode === 'space' ? ' ' : '<br>';
                    rendered = rendered
                        .replace(/\s*\n+\s*/g, sep)
                        .replace(/(?:<br>\s*){2,}/gi, '<br>')
                        .replace(/^(?:<br>|\s)+|(?:<br>|\s)+$/gi, '')
                        .trim();
                    cells.push(escapeTablePipes(rendered));
                    aligns.push(extractCellAlign(cell));
                }
                return { cells, aligns };
            };

            const header = renderRowCells(headerRow);
            const bodies = bodyRows.map((tr) => renderRowCells(tr));
            const colCount = Math.max(
                header.cells.length,
                ...bodies.map((b) => b.cells.length),
                1
            );

            const pad = (cells: string[]): string[] => {
                const copy = [...cells];
                while (copy.length < colCount) copy.push('');
                return copy;
            };

            const aligns: Array<'left' | 'center' | 'right' | ''> = [];
            for (let c = 0; c < colCount; c++) {
                aligns.push(header.aligns[c] || bodies.find((b) => b.aligns[c])?.aligns[c] || '');
            }

            const lines: string[] = [];
            lines.push(`| ${pad(header.cells).join(' | ')} |`);
            lines.push(`| ${aligns.map(alignSeparator).join(' | ')} |`);
            for (const body of bodies) {
                lines.push(`| ${pad(body.cells).join(' | ')} |`);
            }
            return `\n\n${lines.join('\n')}\n\n`;
        },
    });

    // 7. Safe hyperlinks (supports terminal OSC 8 clickable links; drops javascript: & empty links)
    service.addRule('safeLinks', {
        filter: 'a',
        replacement: (content, node) => {
            const el = node as Element;
            const rawHref = el.getAttribute('href');
            const safeHref = sanitizeHref(rawHref);
            const label = content.trim();
            if (!safeHref) return label;
            if (!label) return safeHref;
            const title = el.getAttribute('title')?.trim();
            const titlePart = title ? ` "${title.replace(/"/g, '\\"')}"` : '';
            return `[${label}](${safeHref}${titlePart})`;
        },
    });

    // 7b. Safe images (![alt](src "title")) with <figure>/<figcaption> support
    service.addRule('safeImage', {
        filter: 'img',
        replacement: (_content, node) => {
            const el = node as Element;
            const safeSrc = sanitizeImageSrc(el.getAttribute('src'));
            const alt = normalizeUnicodeWhitespace(el.getAttribute('alt') || '', { preserveNewlines: false })
                .replace(/\]/g, '\\]');
            if (!safeSrc) return alt;
            const title = normalizeUnicodeWhitespace(el.getAttribute('title') || '', { preserveNewlines: false });
            const titlePart = title ? ` "${title.replace(/"/g, '\\"')}"` : '';
            const wrappedSrc = /\s/.test(safeSrc) ? `<${safeSrc}>` : safeSrc;
            return `![${alt}](${wrappedSrc}${titlePart})`;
        },
    });
    service.addRule('figureBlock', {
        filter: 'figure',
        replacement: (content) => `\n\n${content.trim()}\n\n`,
    });
    service.addRule('figcaptionElement', {
        filter: 'figcaption',
        replacement: (content, node) => {
            const clean = content.trim();
            if (!clean) return '';
            const figure = (node as Element).closest('figure');
            const imgAlt = (figure?.querySelector('img')?.getAttribute('alt') || '').trim();
            // Avoid repeating the exact caption when it was promoted into img[alt]
            if (imgAlt && imgAlt === clean) return '';
            return `\n\n_${clean}_`;
        },
    });

    // 8. Clean <details><summary> blocks
    service.addRule('detailsBlock', {
        filter: 'details',
        replacement: (content) => `\n\n${content.trim()}\n\n`,
    });
    service.addRule('summaryElement', {
        filter: 'summary',
        replacement: (content) => {
            const clean = content.trim();
            return clean ? `**${clean}**\n\n` : '';
        },
    });

    // 9. Clean definition lists (<dl><dt><dd>)
    service.addRule('definitionList', {
        filter: 'dl',
        replacement: (content) => `\n\n${content.trim()}\n\n`,
    });
    service.addRule('definitionTerm', {
        filter: 'dt',
        replacement: (content) => {
            const clean = content.trim();
            return clean ? `**${clean}**\n` : '';
        },
    });
    service.addRule('definitionDescription', {
        filter: 'dd',
        replacement: (content) => {
            const clean = content.trim();
            return clean ? `- ${clean}\n` : '';
        },
    });

    // 10. Clean nested blockquotes without orphaned blank whitespace lines
    service.addRule('cleanBlockquote', {
        filter: 'blockquote',
        replacement: (content) => {
            const inner = content
                .replace(/^\n+|\n+$/g, '')
                .replace(/^[ \t]+$/gm, '');
            if (!inner) return '';
            const quoted = inner
                .split('\n')
                .map((line) => (line.length > 0 ? `> ${line}` : '>'))
                .join('\n');
            return `\n\n${quoted}\n\n`;
        },
    });

    return service;
}

/**
 * Post-process Markdown while keeping fenced code blocks strictly untouched.
 */
function finalizeMarkdown(raw: string): string {
    if (!raw) return '';
    const lines = normalizeUnicodeWhitespace(raw, { preserveNewlines: true }).split('\n');
    const out: string[] = [];

    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let consecutiveBlank = 0;

    for (const line of lines) {
        if (inFence) {
            out.push(line);
            const closeMatch = line.match(new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`));
            if (closeMatch) {
                inFence = false;
                fenceChar = '';
                fenceLen = 0;
            }
            continue;
        }

        const openMatch = line.match(/^(\s*)(`{3,}|~{3,})([^\n]*)$/);
        if (openMatch) {
            inFence = true;
            fenceChar = openMatch[2][0];
            fenceLen = openMatch[2].length;
            consecutiveBlank = 0;
            out.push(line.replace(/[ \t]+$/, ''));
            continue;
        }

        // Outside code fences: strip trailing whitespace
        const cleaned = line.replace(/[ \t]+$/, '');
        if (cleaned.length === 0) {
            consecutiveBlank += 1;
            if (consecutiveBlank <= 1) {
                out.push('');
            }
        } else {
            consecutiveBlank = 0;
            out.push(cleaned);
        }
    }

    return out.join('\n').trim();
}

function appendPerplexityReferences(text: string, citations: DecodeCitation[]): string {
    if (!citations.length) return text;
    const refs = citations
        .map((c, i) => `[${i + 1}] ${c.label || c.url}\n    ${c.url}`)
        .join('\n');
    return `${text}\n\n--- References ---\n${refs}`;
}

const serviceCache = new Map<string, TurnDown>();

function getService(options: DecoderOptions = {}): TurnDown {
    const key = `${options.defaultCodeLanguage || 'text'}::${options.tableCellNewlineMode || 'br'}`;
    let service = serviceCache.get(key);
    if (!service) {
        service = createTurndownService(options);
        serviceCache.set(key, service);
    }
    return service;
}

export class DecoderMarkdown implements Decoder {
    async decode(input: Element, options?: DecoderOptions): Promise<string> {
        const res = await this.decodeWithMeta(input, options);
        return res.text;
    }

    async decodeWithMeta(input: Element, options: DecoderOptions = {}): Promise<DecodedOutput> {
        try {
            if (!input) {
                return { text: '', citations: [] };
            }

            const { root, citations } = normalizeResponseDom(input, options);
            const service = getService(options);
            const rawMarkdown = service.turndown(root as HTMLElement);
            let text = finalizeMarkdown(rawMarkdown);

            if (options.host === 'perplexity.ai' && citations.length > 0) {
                text = appendPerplexityReferences(text, citations);
            }

            return { text, citations };
        } catch (error) {
            console.error('Error decoding markdown:', error);
            return {
                text: normalizeUnicodeWhitespace(input?.textContent || '', { preserveNewlines: true }).trim(),
                citations: [],
            };
        }
    }
}
