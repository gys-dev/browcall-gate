import { DecodedOutput, Decoder, DecoderOptions } from './base';
import { normalizeResponseDom } from './dom-normalizer';
import { normalizeUnicodeWhitespace, sanitizeImageSrc } from './html-codec';

const BLOCK_DOUBLE_NEWLINE_TAGS = new Set([
    'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'PRE', 'BLOCKQUOTE', 'TABLE', 'UL', 'OL', 'DL', 'DETAILS', 'SECTION', 'ARTICLE',
]);

const BLOCK_SINGLE_NEWLINE_TAGS = new Set([
    'DIV', 'LI', 'TR', 'DT', 'DD', 'SUMMARY', 'FIGCAPTION', 'HEADER', 'FOOTER',
]);

interface PlainContext {
    out: string[];
    codeBlocks: string[];
}

function extractPlainNode(node: Node, ctx: PlainContext): void {
    if (node.nodeType === 3 /* TEXT_NODE */) {
        const val = node.nodeValue || '';
        if (val) {
            ctx.out.push(normalizeUnicodeWhitespace(val, { preserveNewlines: true }));
        }
        return;
    }

    if (node.nodeType !== 1 /* ELEMENT_NODE */) {
        return;
    }

    const el = node as Element;
    const tag = el.tagName;

    if (tag === 'BR') {
        ctx.out.push('\n');
        return;
    }

    if (tag === 'HR') {
        ctx.out.push('\n\n---\n\n');
        return;
    }

    if (tag === 'IMG') {
        const alt = normalizeUnicodeWhitespace(el.getAttribute('alt') || '', { preserveNewlines: false });
        const safeSrc = sanitizeImageSrc(el.getAttribute('src'));
        const isDataUri = Boolean(safeSrc && /^data:/i.test(safeSrc));
        if (alt && safeSrc && !isDataUri) {
            ctx.out.push(`[Image: ${alt}] (${safeSrc})`);
        } else if (alt) {
            ctx.out.push(`[Image: ${alt}]`);
        } else if (safeSrc && !isDataUri) {
            ctx.out.push(`[Image: ${safeSrc}]`);
        }
        return;
    }

    // Preserve code block formatting & indentation verbatim via placeholder
    if (tag === 'PRE' || el.getAttribute('data-bc-code-block') === 'true') {
        const codeEl = el.querySelector('code');
        const raw = normalizeUnicodeWhitespace(codeEl ? codeEl.textContent || '' : el.textContent || '', {
            preserveNewlines: true,
        })
            .replace(/^\n/, '')
            .replace(/\n$/, '');
        if (raw) {
            const token = `\u0000BC_PLAIN_CODE_${ctx.codeBlocks.length}\u0000`;
            ctx.codeBlocks.push(raw);
            ctx.out.push('\n\n', token, '\n\n');
        }
        return;
    }

    // Table rows joined cleanly with " | "
    if (tag === 'TR') {
        const cells = Array.from(el.children).filter((c) => c.tagName === 'TH' || c.tagName === 'TD');
        const cellTexts = cells.map((cell) => {
            const cellCtx: PlainContext = { out: [], codeBlocks: ctx.codeBlocks };
            cell.childNodes.forEach((child) => extractPlainNode(child, cellCtx));
            return cellCtx.out.join('').replace(/\s+/g, ' ').trim();
        });
        ctx.out.push(cellTexts.join(' | '), '\n');
        return;
    }

    if (BLOCK_DOUBLE_NEWLINE_TAGS.has(tag)) {
        ctx.out.push('\n\n');
        el.childNodes.forEach((child) => extractPlainNode(child, ctx));
        ctx.out.push('\n\n');
        return;
    }

    if (BLOCK_SINGLE_NEWLINE_TAGS.has(tag)) {
        if (tag === 'LI') {
            const checkbox = el.querySelector(':scope > input[type="checkbox"]') as HTMLInputElement | null;
            if (checkbox) {
                ctx.out.push(checkbox.hasAttribute('checked') || checkbox.checked ? '[x] ' : '[ ] ');
            }
        }
        el.childNodes.forEach((child) => extractPlainNode(child, ctx));
        ctx.out.push('\n');
        return;
    }

    if (tag === 'INPUT' && el.getAttribute('type') === 'checkbox') {
        return;
    }

    el.childNodes.forEach((child) => extractPlainNode(child, ctx));
}

function finalizePlain(raw: string, codeBlocks: string[]): string {
    const cleaned = raw
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    if (codeBlocks.length === 0) return cleaned;
    return cleaned.replace(/\u0000BC_PLAIN_CODE_(\d+)\u0000/g, (_m, idx: string) => codeBlocks[Number(idx)] ?? '');
}

export class DecoderPlain implements Decoder {
    async decode(input: Element, options?: DecoderOptions): Promise<string> {
        const res = await this.decodeWithMeta(input, options);
        return res.text;
    }

    async decodeWithMeta(input: Element, options: DecoderOptions = {}): Promise<DecodedOutput> {
        if (!input) {
            return { text: '', citations: [] };
        }
        const { root, citations } = normalizeResponseDom(input, options);
        const ctx: PlainContext = { out: [], codeBlocks: [] };
        extractPlainNode(root, ctx);
        return {
            text: finalizePlain(ctx.out.join(''), ctx.codeBlocks),
            citations,
        };
    }
}
