import { DecodeCitation, DecoderOptions } from './base';
import { normalizeUnicodeWhitespace, pickBestSrcsetUrl, sanitizeHref, sanitizeImageSrc } from './html-codec';

export interface NormalizedDomResult {
    root: Element;
    citations: DecodeCitation[];
}

const DEFAULT_NOISE_SELECTOR = [
    'script',
    'style',
    'noscript',
    'template',
    'svg',
    'button',
    '[hidden]',
    '.sr-only',
    '[data-testid="code-block-copy"]',
    '[data-testid="message-actions"]',
    '[data-chrome]',
    '[data-markdown-copy="exclude"]',
    '[data-code-block-controls="true"]',
    '[data-d-component="spacer"]',
    '.code-block-decoration',
    '[data-cds="Collapsible"]',
    'h4[data-conversation-role="assistant"]',
    '[style*="display: none"]',
    '[style*="display:none"]',
    '[style*="visibility: hidden"]',
    '[style*="visibility:hidden"]',
].join(', ');

const KNOWN_CODE_LANGUAGES = new Set([
    'bash', 'sh', 'shell', 'zsh', 'fish', 'powershell', 'ps1', 'cmd', 'bat',
    'js', 'javascript', 'jsx', 'mjs', 'cjs',
    'ts', 'typescript', 'tsx', 'mts', 'cts',
    'py', 'python', 'rb', 'ruby', 'go', 'golang', 'rs', 'rust',
    'java', 'kotlin', 'kt', 'scala', 'swift', 'objc', 'dart',
    'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'cs', 'csharp', 'fs', 'fsharp',
    'php', 'perl', 'lua', 'r', 'matlab', 'elixir', 'erlang', 'haskell', 'clojure',
    'sql', 'postgres', 'postgresql', 'mysql', 'sqlite', 'graphql', 'gql', 'prisma',
    'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'env', 'dotenv', 'xml', 'csv',
    'html', 'htm', 'css', 'scss', 'sass', 'less', 'svg',
    'md', 'markdown', 'mdx', 'latex', 'tex', 'rst', 'text', 'plaintext', 'txt', 'log',
    'diff', 'patch', 'dockerfile', 'docker', 'makefile', 'make', 'cmake', 'nginx',
    'terraform', 'tf', 'hcl', 'proto', 'protobuf', 'solidity', 'sol', 'zig', 'nim', 'wasm',
    'regex', 'http', 'mermaid', 'ascii', 'console', 'output',
]);

const LANGUAGE_ALIASES: Record<string, string> = {
    js: 'javascript',
    ts: 'typescript',
    py: 'python',
    sh: 'bash',
    shell: 'bash',
    yml: 'yaml',
    rb: 'ruby',
    rs: 'rust',
    golang: 'go',
    'c++': 'cpp',
    'c#': 'csharp',
    plaintext: 'text',
    txt: 'text',
    md: 'markdown',
};

function safeQueryRemove(root: Element, selector: string): void {
    if (!selector || !selector.trim()) return;
    try {
        root.querySelectorAll(selector).forEach((el) => el.remove());
    } catch {
        // Fallback: remove valid individual comma-separated rules
        const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
        for (const part of parts) {
            try {
                root.querySelectorAll(part).forEach((el) => el.remove());
            } catch {
                // Skip invalid selector rule
            }
        }
    }
}

function normalizeLanguageToken(raw: string | null | undefined): string {
    if (!raw) return '';
    const cleaned = raw.trim().toLowerCase().replace(/^language-|^lang-/, '').split(/\s+/)[0] || '';
    if (!cleaned) return '';
    if (LANGUAGE_ALIASES[cleaned]) return LANGUAGE_ALIASES[cleaned];
    if (KNOWN_CODE_LANGUAGES.has(cleaned)) return cleaned;
    return '';
}

function detectLanguageFromElement(container: Element, codeEl: Element | null): string {
    // 1. Explicit data attributes on container or codeEl
    const dataAttrs = ['data-language', 'data-lang', 'data-bc-lang'];
    for (const target of [codeEl, container]) {
        if (!target) continue;
        for (const attr of dataAttrs) {
            const val = normalizeLanguageToken(target.getAttribute(attr));
            if (val) return val;
        }
    }

    // 2. class="language-*" / "lang-*" / "hljs language-*"
    for (const target of [codeEl, container]) {
        if (!target) continue;
        const cls = target.getAttribute('class') || '';
        const match = cls.match(/(?:^|\s)(?:language|lang)-([a-zA-Z0-9+#._-]+)/i);
        if (match) {
            const normalized = normalizeLanguageToken(match[1]);
            if (normalized) return normalized;
            return match[1].toLowerCase();
        }
    }

    // 3. Look inside header/decoration siblings or child chrome elements (outside <code>)
    const headerSelectors = [
        '.code-block-decoration span',
        '.code-block-decoration',
        '[class*="header"] span',
        '[class*="header"]',
        'div > span:first-child',
        'div:first-child',
    ];
    for (const sel of headerSelectors) {
        let candidates: Element[] = [];
        try {
            candidates = Array.from(container.querySelectorAll(sel));
        } catch {
            continue;
        }
        for (const cand of candidates) {
            if (codeEl && (cand === codeEl || codeEl.contains(cand) || cand.contains(codeEl))) {
                continue;
            }
            if (cand.tagName === 'BUTTON' || cand.closest('button')) continue;
            const rawText = (cand.textContent || '')
                .replace(/copy\s*code|copy|copied|edit|run|download|wrap/gi, '')
                .trim();
            const token = normalizeLanguageToken(rawText);
            if (token) return token;
        }
    }

    return '';
}

function extractCodeMirrorText(cmRoot: Element): string {
    const lines = Array.from(cmRoot.querySelectorAll('.cm-line'));
    if (lines.length === 0) {
        return cmRoot.textContent || '';
    }
    return lines
        .map((line) => {
            // Empty CodeMirror line contains a single <br>
            const clone = line.cloneNode(true) as Element;
            clone.querySelectorAll('br').forEach((br) => br.remove());
            return normalizeUnicodeWhitespace(clone.textContent || '', { preserveNewlines: true });
        })
        .join('\n');
}

function extractElementCodeText(el: Element): string {
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll('button, [data-testid="code-block-copy"], .code-block-decoration, svg, script, style').forEach((n) => n.remove());
    // Replace <br> with newline inside code blocks
    clone.querySelectorAll('br').forEach((br) => {
        br.replaceWith(el.ownerDocument.createTextNode('\n'));
    });
    return normalizeUnicodeWhitespace(clone.textContent || '', { preserveNewlines: true });
}

function isInsideNormalizedCodeBlock(el: Element): boolean {
    let curr = el.parentElement;
    while (curr) {
        if (curr.getAttribute('data-bc-code-block') === 'true') return true;
        curr = curr.parentElement;
    }
    return false;
}

function makeCanonicalCodePre(doc: Document, codeText: string, language: string, defaultLang: string): HTMLPreElement {
    const pre = doc.createElement('pre');
    const lang = language || defaultLang || 'text';
    pre.setAttribute('data-bc-code-block', 'true');
    pre.setAttribute('data-bc-lang', lang);

    const code = doc.createElement('code');
    code.setAttribute('class', `language-${lang}`);
    // Trim only leading/trailing single newline introduced by wrapper formatting; preserve indentation!
    const normalized = codeText.replace(/^\n/, '').replace(/\n$/, '');
    code.textContent = normalized;
    pre.appendChild(code);
    return pre;
}

function normalizeMathNodes(root: Element): void {
    const doc = root.ownerDocument;

    // 1. KaTeX display & inline math
    const katexNodes = Array.from(root.querySelectorAll('.katex-display, .katex'));
    for (const node of katexNodes) {
        if (!root.contains(node)) continue;
        // Skip inner .katex when its .katex-display wrapper will be handled
        if (!node.classList.contains('katex-display') && node.closest('.katex-display')) {
            continue;
        }
        const annotation = node.querySelector('annotation[encoding="application/x-tex"]');
        const tex = annotation?.textContent?.trim();
        if (!tex) continue;

        const isDisplay = node.classList.contains('katex-display');
        const marker = doc.createElement(isDisplay ? 'div' : 'span');
        marker.setAttribute('data-bc-math', isDisplay ? 'display' : 'inline');
        marker.setAttribute('data-bc-math-tex', tex);
        marker.textContent = isDisplay ? `\n$$\n${tex}\n$$\n` : `$${tex}$`;
        node.replaceWith(marker);
    }

    // 2. MathJax / generic [data-math]
    const mathJaxNodes = Array.from(root.querySelectorAll('mjx-container, [data-math]'));
    for (const node of mathJaxNodes) {
        if (!root.contains(node)) continue;
        const dataMath = node.getAttribute('data-math')?.trim();
        const annotation = node.querySelector('annotation[encoding="application/x-tex"]');
        const tex = dataMath || annotation?.textContent?.trim();
        if (!tex) continue;

        const isDisplay = node.getAttribute('display') === 'true' || node.getAttribute('display') === 'block';
        const marker = doc.createElement(isDisplay ? 'div' : 'span');
        marker.setAttribute('data-bc-math', isDisplay ? 'display' : 'inline');
        marker.setAttribute('data-bc-math-tex', tex);
        marker.textContent = isDisplay ? `\n$$\n${tex}\n$$\n` : `$${tex}$`;
        node.replaceWith(marker);
    }
}

function detectLanguageFromWidget(widget: Element, codeEl: Element | null): string {
    const candidates: Array<string | null> = [
        widget.getAttribute('data-language'),
        widget.querySelector('[data-language]')?.getAttribute('data-language') || null,
        codeEl?.getAttribute('data-language') || null,
    ];
    for (const raw of candidates) {
        const normalized = normalizeLanguageToken(raw);
        if (normalized) return normalized;
        if (raw && raw.trim()) {
            const clean = raw.trim().toLowerCase().replace(/^language-|^lang-/, '');
            if (/^[a-z0-9+#._-]{1,24}$/.test(clean)) return clean;
        }
    }
    return detectLanguageFromElement(widget, codeEl);
}

function normalizeCodeBlocks(root: Element, defaultLang: string): void {
    const doc = root.ownerDocument;

    // 0. Modern ChatGPT code widgets ([data-client-defined-widget="code_block"], [data-code-block="true"])
    //    Includes BOTH highlighted <pre> blocks (with data-chatgpt-copy-code) AND
    //    plain/http/file-tree blocks ([data-code-block-source="true"] > <code> with NO <pre>).
    Array.from(root.querySelectorAll('[data-client-defined-widget="code_block"], [data-code-block="true"]')).forEach(
        (widget) => {
            if (!root.contains(widget) || isInsideNormalizedCodeBlock(widget)) return;
            // Skip inner [data-code-block="true"] when its outer widget wrapper will handle it
            if (
                widget.getAttribute('data-code-block') === 'true' &&
                widget.closest('[data-client-defined-widget="code_block"]')
            ) {
                return;
            }

            const copyContainer =
                widget.getAttribute('data-chatgpt-copy-code') !== null
                    ? widget
                    : widget.querySelector('[data-chatgpt-copy-code]');
            const copyAttr = copyContainer?.getAttribute('data-chatgpt-copy-code');

            const sourceEl = widget.querySelector(
                '[data-code-block-source="true"] code, [data-code-block-source="true"], pre code, pre, code[class*="whitespace-pre"], code'
            );
            const domText = sourceEl ? extractElementCodeText(sourceEl) : '';

            // Prefer exact uncorrupted data-chatgpt-copy-code unless live DOM grew longer mid-stream
            const normalizedCopy = copyAttr
                ? normalizeUnicodeWhitespace(copyAttr, { preserveNewlines: true })
                : '';
            const text =
                normalizedCopy && normalizedCopy.length >= domText.length
                    ? normalizedCopy
                    : domText;

            const lang = detectLanguageFromWidget(widget, sourceEl);
            widget.replaceWith(makeCanonicalCodePre(doc, text, lang, defaultLang));
        }
    );

    // 1. Gemini <code-block> custom elements
    Array.from(root.querySelectorAll('code-block')).forEach((block) => {
        if (!root.contains(block) || isInsideNormalizedCodeBlock(block)) return;
        const codeEl = block.querySelector('pre code, code.code-container, code');
        const lang = detectLanguageFromElement(block, codeEl);
        const text = codeEl ? extractElementCodeText(codeEl) : extractElementCodeText(block);
        block.replaceWith(makeCanonicalCodePre(doc, text, lang, defaultLang));
    });

    // 2. ChatGPT CodeMirror blocks ([data-d-component="code-block"] or standalone .cm-editor)
    Array.from(root.querySelectorAll('[data-d-component="code-block"], .cm-editor')).forEach((block) => {
        if (!root.contains(block) || isInsideNormalizedCodeBlock(block)) return;
        // Skip .cm-editor inside an already-matched [data-d-component="code-block"]
        if (block.classList.contains('cm-editor') && block.closest('[data-d-component="code-block"]')) {
            return;
        }
        const cmContent = block.querySelector('.cm-content') || (block.classList.contains('cm-editor') ? block : null);
        const codeEl = block.querySelector('pre code, code');
        const lang = detectLanguageFromElement(block, codeEl || cmContent);
        const text = cmContent
            ? extractCodeMirrorText(cmContent)
            : codeEl
              ? extractElementCodeText(codeEl)
              : extractElementCodeText(block);
        block.replaceWith(makeCanonicalCodePre(doc, text, lang, defaultLang));
    });

    // 3. Standard / ChatGPT legacy / Claude / Shiki / Highlight.js <pre> blocks
    Array.from(root.querySelectorAll('pre')).forEach((pre) => {
        if (!root.contains(pre) || pre.getAttribute('data-bc-code-block') === 'true' || isInsideNormalizedCodeBlock(pre)) {
            return;
        }
        const codeEl = pre.querySelector('code');
        const lang = detectLanguageFromElement(pre, codeEl);
        const text = codeEl ? extractElementCodeText(codeEl) : extractElementCodeText(pre);
        pre.replaceWith(makeCanonicalCodePre(doc, text, lang, defaultLang));
    });
}

function extractCitations(root: Element): DecodeCitation[] {
    const doc = root.ownerDocument;
    const citations: DecodeCitation[] = [];
    const seenByUrl = new Map<string, number>();

    const recordCitation = (rawUrl: string | null, rawLabel?: string | null): number | null => {
        const safeUrl = sanitizeHref(rawUrl);
        if (!safeUrl) return null;
        if (seenByUrl.has(safeUrl)) {
            return seenByUrl.get(safeUrl)!;
        }
        const index = citations.length + 1;
        seenByUrl.set(safeUrl, index);
        citations.push({
            url: safeUrl,
            label: rawLabel?.trim() || undefined,
        });
        return index;
    };

    // Perplexity a.citation & ChatGPT webpage-citation-pill
    const selector = 'a.citation, [data-testid="webpage-citation-pill"]';
    Array.from(root.querySelectorAll(selector)).forEach((el) => {
        if (!root.contains(el)) return;
        const anchor = el.tagName === 'A' ? el : el.querySelector('a[href]');
        if (!anchor) return;
        const href = anchor.getAttribute('href');
        const label = anchor.getAttribute('aria-label') || anchor.getAttribute('title') || anchor.textContent?.trim();
        const idx = recordCitation(href, label);
        if (idx !== null) {
            const marker = doc.createElement('span');
            marker.setAttribute('data-bc-citation', String(idx));
            marker.textContent = ` [${idx}]`;
            el.replaceWith(marker);
        }
    });

    return citations;
}

function unwrapElement(el: Element): void {
    const parent = el.parentNode;
    if (!parent) return;
    while (el.firstChild) {
        parent.insertBefore(el.firstChild, el);
    }
    el.remove();
}

function normalizeListStructure(root: Element): void {
    // ChatGPT DIL wraps <li> contents in nested <div><div data-d-list-item-content="">...</div></div>
    const listItems = Array.from(root.querySelectorAll('li'));
    for (const li of listItems) {
        let changed = true;
        let guard = 0;
        while (changed && guard < 10) {
            changed = false;
            guard += 1;
            const childDivs = Array.from(li.children).filter(
                (child) => child.tagName === 'DIV' && !child.hasAttribute('data-bc-math')
            );
            for (const div of childDivs) {
                if (div.querySelector('pre[data-bc-code-block="true"], table')) {
                    // Only unwrap if it's purely a wrapper around list item content
                    if (div.hasAttribute('data-d-list-item-content') || div.children.length === 1) {
                        unwrapElement(div);
                        changed = true;
                    }
                    continue;
                }
                unwrapElement(div);
                changed = true;
            }
        }
    }
}

function normalizeInlineWrappers(root: Element): void {
    // Unwrap ChatGPT DIL inline strong/text/stream-run wrapper spans
    Array.from(
        root.querySelectorAll('span[data-d-default-strong], span[data-d-text-flow][data-d-inline], span[data-d-stream-run]')
    ).forEach((span) => {
        if (!root.contains(span)) return;
        if (span.closest('pre[data-bc-code-block="true"]')) return;
        unwrapElement(span);
    });

    // Merge directly adjacent identical inline emphasis nodes, AND merge
    // <strong>...</strong> [ws] <code>...</code> [ws] <strong>...</strong>
    // so ChatGPT's split bold runs around inline code emit valid CommonMark (**B. `/`:**).
    const inlineTags = ['STRONG', 'B', 'EM', 'I'];
    for (const tag of inlineTags) {
        Array.from(root.querySelectorAll(tag.toLowerCase())).forEach((el) => {
            if (!root.contains(el) || el.closest('pre[data-bc-code-block="true"]')) return;
            while (root.contains(el)) {
                let next = el.nextSibling;
                if (next && next.nodeType === 1 && (next as Element).tagName === tag) {
                    while (next.firstChild) {
                        el.appendChild(next.firstChild);
                    }
                    next.remove();
                    continue;
                }
                // Check for optional whitespace + <code> + optional whitespace + same emphasis tag
                if (tag === 'STRONG' || tag === 'B') {
                    const buffered: Node[] = [];
                    let cursor: Node | null = next;
                    let sawCode = false;
                    while (cursor) {
                        if (cursor.nodeType === 3 && /^\s*$/.test(cursor.nodeValue || '')) {
                            buffered.push(cursor);
                            cursor = cursor.nextSibling;
                            continue;
                        }
                        if (cursor.nodeType === 1 && (cursor as Element).tagName === 'CODE' && !sawCode) {
                            sawCode = true;
                            buffered.push(cursor);
                            cursor = cursor.nextSibling;
                            continue;
                        }
                        break;
                    }
                    if (
                        sawCode &&
                        cursor &&
                        cursor.nodeType === 1 &&
                        (cursor as Element).tagName === tag
                    ) {
                        for (const node of buffered) {
                            el.appendChild(node);
                        }
                        while (cursor.firstChild) {
                            el.appendChild(cursor.firstChild);
                        }
                        (cursor as Element).remove();
                        continue;
                    }
                }
                break;
            }
        });
    }
}

function resolveImageSrc(img: Element): string | null {
    const directCandidates = [
        img.getAttribute('src'),
        img.getAttribute('data-src'),
        img.getAttribute('data-lazy-src'),
        img.getAttribute('data-original'),
        img.getAttribute('data-full-src'),
    ];
    for (const cand of directCandidates) {
        const safe = sanitizeImageSrc(cand);
        if (safe) return safe;
    }

    const srcsetCandidates = [
        img.getAttribute('srcset'),
        img.getAttribute('data-srcset'),
    ];
    const picture = img.closest('picture');
    if (picture) {
        picture.querySelectorAll('source[srcset]').forEach((srcEl) => {
            srcsetCandidates.push(srcEl.getAttribute('srcset'));
        });
    }
    for (const srcset of srcsetCandidates) {
        const picked = pickBestSrcsetUrl(srcset);
        const safe = sanitizeImageSrc(picked);
        if (safe) return safe;
    }
    return null;
}

function isTrackingPixel(img: Element): boolean {
    const w = img.getAttribute('width');
    const h = img.getAttribute('height');
    if (w && h && Number(w) <= 1 && Number(h) <= 1) {
        return true;
    }
    return false;
}

function normalizeImages(root: Element): void {
    const doc = root.ownerDocument;

    // 0. ChatGPT DIL image frames ([data-d-component="image"], [data-d-image-frame]):
    //    Replace the entire frame (loading shimmer, share/favorite buttons, floating source pill <a>)
    //    with a single clean canonical <img> node.
    Array.from(root.querySelectorAll('[data-d-component="image"], [data-d-image-frame]')).forEach((frame) => {
        if (!root.contains(frame)) return;
        // Skip inner [data-d-component="image"] when outer [data-d-image-frame] will handle it
        if (
            frame.getAttribute('data-d-component') === 'image' &&
            frame.parentElement?.closest('[data-d-image-frame]')
        ) {
            return;
        }
        const img = frame.querySelector('img');
        if (!img) return;
        const safeSrc = resolveImageSrc(img);
        if (!safeSrc) {
            const alt = (img.getAttribute('alt') || '').trim();
            if (alt) {
                frame.replaceWith(doc.createTextNode(alt));
            } else {
                frame.remove();
            }
            return;
        }
        const cleanImg = doc.createElement('img');
        cleanImg.setAttribute('src', safeSrc);
        const alt = (img.getAttribute('alt') || '').trim();
        if (alt) cleanImg.setAttribute('alt', alt);
        const title = (img.getAttribute('title') || '').trim();
        if (title) cleanImg.setAttribute('title', title);
        frame.replaceWith(cleanImg);
    });

    // 1. Canonicalize <picture> elements down to their resolved <img>
    Array.from(root.querySelectorAll('picture')).forEach((picture) => {
        if (!root.contains(picture)) return;
        const img = picture.querySelector('img');
        if (!img) {
            // <picture> with only <source>
            const source = picture.querySelector('source[srcset]');
            const picked = pickBestSrcsetUrl(source?.getAttribute('srcset'));
            const safe = sanitizeImageSrc(picked);
            if (safe) {
                const synthetic = doc.createElement('img');
                synthetic.setAttribute('src', safe);
                synthetic.setAttribute('alt', source?.getAttribute('alt') || '');
                picture.replaceWith(synthetic);
            } else {
                picture.remove();
            }
            return;
        }
        const safeSrc = resolveImageSrc(img);
        if (!safeSrc) {
            picture.remove();
            return;
        }
        img.setAttribute('src', safeSrc);
        picture.replaceWith(img);
    });

    // 2. Normalize all remaining <img> elements (lazy-loading, srcset, tracking pixels, unsafe schemes)
    Array.from(root.querySelectorAll('img')).forEach((img) => {
        if (!root.contains(img)) return;
        if (isTrackingPixel(img)) {
            img.remove();
            return;
        }
        const safeSrc = resolveImageSrc(img);
        if (!safeSrc) {
            const alt = (img.getAttribute('alt') || '').trim();
            if (alt) {
                img.replaceWith(doc.createTextNode(alt));
            } else {
                img.remove();
            }
            return;
        }
        img.setAttribute('src', safeSrc);
        const figure = img.closest('figure');
        if (figure && !(img.getAttribute('alt') || '').trim()) {
            const cap = figure.querySelector('figcaption')?.textContent?.trim();
            if (cap) {
                img.setAttribute('alt', cap);
            }
        }
    });
}

function normalizeTables(root: Element): void {
    const doc = root.ownerDocument;
    Array.from(root.querySelectorAll('table')).forEach((table) => {
        if (!root.contains(table)) return;

        // 1. Promote first row of all-<th> cells into <thead> if missing
        if (!table.querySelector('thead')) {
            const firstRow = table.querySelector('tr');
            if (firstRow) {
                const cells = Array.from(firstRow.children).filter(
                    (c) => c.tagName === 'TH' || c.tagName === 'TD'
                );
                if (cells.length > 0 && cells.every((c) => c.tagName === 'TH')) {
                    const thead = doc.createElement('thead');
                    thead.appendChild(firstRow);
                    table.insertBefore(thead, table.firstChild);
                }
            }
        }

        // 2. Normalize cells: expand colspan & flatten nested block tags (<p>, <div>) into <br>
        const rows = Array.from(table.querySelectorAll('tr'));
        for (const row of rows) {
            const cells = Array.from(row.children).filter((c) => c.tagName === 'TH' || c.tagName === 'TD');
            for (const cell of cells) {
                // Flatten nested block <p>/<div> elements inside cell into <br>-separated inline content
                const blocks = Array.from(cell.querySelectorAll('p, div')).filter(
                    (b) => !b.closest('pre[data-bc-code-block="true"]') && !b.hasAttribute('data-bc-math')
                );
                for (let idx = blocks.length - 1; idx >= 0; idx--) {
                    const blk = blocks[idx];
                    if (blk.nextSibling) {
                        blk.after(doc.createElement('br'));
                    }
                    unwrapElement(blk);
                }

                // Expand colspan so GFM table columns remain aligned
                const colspanAttr = cell.getAttribute('colspan');
                const colspan = colspanAttr ? parseInt(colspanAttr, 10) : 1;
                if (Number.isFinite(colspan) && colspan > 1 && colspan <= 12) {
                    cell.removeAttribute('colspan');
                    for (let k = 1; k < colspan; k++) {
                        const filler = doc.createElement(cell.tagName.toLowerCase());
                        cell.after(filler);
                    }
                }
            }
        }
    });
}

function stripZeroWidthTextNodes(root: Element): void {
    const doc = root.ownerDocument;
    const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    let node = walker.nextNode();
    while (node) {
        if (node.nodeValue && !node.parentElement?.closest('pre[data-bc-code-block="true"]')) {
            node.nodeValue = normalizeUnicodeWhitespace(node.nodeValue, { preserveNewlines: true });
        }
        node = walker.nextNode();
    }
}

function normalizeSegmentedControls(root: Element): void {
    const doc = root.ownerDocument;
    Array.from(root.querySelectorAll('[data-d-component="segmented-control"]')).forEach((ctrl) => {
        if (!root.contains(ctrl)) return;
        const buttons = Array.from(ctrl.querySelectorAll('[data-d-component="segmented-control-option"], button[role="radio"]'));
        if (buttons.length === 0) return;
        const p = doc.createElement('p');
        let added = 0;
        for (const btn of buttons) {
            const txt = (btn.getAttribute('aria-label') || btn.textContent || '').trim();
            if (!txt) continue;
            if (added > 0) {
                p.appendChild(doc.createTextNode(' | '));
            }
            const isActive =
                btn.getAttribute('aria-checked') === 'true' || btn.getAttribute('data-state') === 'on';
            if (isActive) {
                const strong = doc.createElement('strong');
                strong.textContent = txt;
                p.appendChild(strong);
            } else {
                p.appendChild(doc.createTextNode(txt));
            }
            added += 1;
        }
        if (added === 0) return;
        ctrl.replaceWith(p);
    });
}

/**
 * Clone and normalize a provider response DOM tree without mutating the original Element.
 */
export function normalizeResponseDom(
    input: Element,
    options: DecoderOptions = {}
): NormalizedDomResult {
    const clone = input.cloneNode(true) as Element;
    const defaultLang = options.defaultCodeLanguage || 'text';

    // 1. User-supplied ignoreSelector first (respecting host overrides)
    if (options.ignoreSelector) {
        safeQueryRemove(clone, options.ignoreSelector);
    }

    // 2. Normalize standalone [data-d-component="segmented-control"] tabs into readable inline text before buttons are stripped
    normalizeSegmentedControls(clone);

    // 3. Canonicalize math & code blocks BEFORE stripping aria-hidden/button/header chrome
    normalizeMathNodes(clone);
    normalizeCodeBlocks(clone, defaultLang);

    // 4. Extract citations BEFORE stripping chrome (unless explicitly disabled)
    const citations = options.extractCitations === false ? [] : extractCitations(clone);

    // 5. Strip noise, hidden elements, copy buttons, SR-only labels, and print-only spans
    safeQueryRemove(clone, DEFAULT_NOISE_SELECTOR);
    safeQueryRemove(clone, '[aria-hidden="true"], .hidden');

    // 6. Normalize provider-specific structural wrappers, images & tables
    normalizeImages(clone);
    normalizeListStructure(clone);
    normalizeInlineWrappers(clone);
    normalizeTables(clone);
    stripZeroWidthTextNodes(clone);

    return { root: clone, citations };
}
