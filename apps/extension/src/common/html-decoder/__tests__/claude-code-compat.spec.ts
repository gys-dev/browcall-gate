// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { decodeResponseElement } from '../../../content/shared/response-decoder';
import { encodeMarkdownToSafeHtml } from '../html-codec';
import { HTML_DATASET } from './fixtures/html-dataset';

/**
 * Lightweight GFM/CommonMark structural checks mirroring marked.lexer() constraints
 * relied on by Claude Code's React + Ink terminal Markdown renderer.
 */
function countUnescapedPipes(rowLine: string): number {
    let trimmed = rowLine.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

    let pipes = 0;
    for (let i = 0; i < trimmed.length; i++) {
        if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
            i += 1;
            continue;
        }
        if (trimmed[i] === '|') {
            pipes += 1;
        }
    }
    return pipes + 1;
}

function validateClaudeCodeTerminalMarkdown(md: string, caseId: string): void {
    const lines = md.split('\n');
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (inFence) {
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
            const info = openMatch[3].trim();
            expect(
                info.length,
                `[${caseId}] Line ${i + 1}: fenced code block must include explicit language (default "text")`
            ).toBeGreaterThan(0);
            inFence = true;
            fenceChar = openMatch[2][0];
            fenceLen = openMatch[2].length;
            continue;
        }

        // No whitespace-only blank lines outside fences
        expect(
            !/^[ \t]+$/.test(line),
            `[${caseId}] Line ${i + 1}: unexpected whitespace-only blank line`
        ).toBe(true);

        // No setext heading underlines (=== or --- directly under non-empty text line)
        if (i > 0 && lines[i - 1].trim() && !/^---$/.test(line.trim())) {
            expect(
                !/^(=+|-+)\s*$/.test(line),
                `[${caseId}] Line ${i + 1}: setext heading underline detected (${JSON.stringify(line)})`
            ).toBe(true);
        }

        // Validate GFM table column consistency
        if (line.trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].trim().startsWith('|')) {
            const sepCells = lines[i + 1].trim();
            if (/^\|(\s*:?-{3,}:?\s*\|)+$/.test(sepCells)) {
                const headerCols = countUnescapedPipes(line);
                const sepCols = countUnescapedPipes(lines[i + 1]);
                expect(
                    sepCols,
                    `[${caseId}] Table separator column mismatch at line ${i + 2}`
                ).toBe(headerCols);

                let rowIdx = i + 2;
                while (rowIdx < lines.length && lines[rowIdx].trim().startsWith('|')) {
                    const rowCols = countUnescapedPipes(lines[rowIdx]);
                    expect(
                        rowCols,
                        `[${caseId}] Table row column mismatch at line ${rowIdx + 1}: ${lines[rowIdx]}`
                    ).toBe(headerCols);
                    rowIdx += 1;
                }
                i = rowIdx - 1;
            }
        }
    }

    expect(inFence, `[${caseId}] Unclosed fenced code block detected`).toBe(false);
}

describe('Claude Code terminal parser compatibility', () => {
    const markdownCases = HTML_DATASET.filter((c) => c.format === 'markdown');

    for (const tc of markdownCases) {
        it(`satisfies terminal rendering invariants for ${tc.id}`, async () => {
            const el = document.createElement('div');
            el.innerHTML = tc.html;
            const { text } = await decodeResponseElement(el, 'markdown', tc.ignoreSelector || '', false, {
                host: tc.host,
                profile: 'claude-code',
            });

            validateClaudeCodeTerminalMarkdown(text, tc.id);
        });
    }

    it('round-trips decoded markdown through encodeMarkdownToSafeHtml without structural drift', async () => {
        const sample = HTML_DATASET.find((c) => c.id === 'table-pipe-in-code-cell')!;
        const el = document.createElement('div');
        el.innerHTML = sample.html;
        const { text: md1 } = await decodeResponseElement(el, 'markdown', '', false, {
            profile: 'claude-code',
        });

        const reencoded = encodeMarkdownToSafeHtml(md1);
        const el2 = document.createElement('div');
        el2.innerHTML = reencoded;
        const { text: md2 } = await decodeResponseElement(el2, 'markdown', '', false, {
            profile: 'claude-code',
        });

        validateClaudeCodeTerminalMarkdown(md2, 'round-trip-table');
        expect(md2).toBe(md1);
    });
});
