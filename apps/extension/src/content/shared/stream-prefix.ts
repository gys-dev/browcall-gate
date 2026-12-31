/**
 * Stabilizes Markdown output while an LLM response is still actively streaming.
 *
 * Anthropic/OpenAI SSE deltas are strictly append-only. If an HTML decoder
 * re-parses an actively mutating block (fenced code block, GFM table, link, or
 * bold emphasis run), earlier prefixes shift mid-word — producing corrupted
 * output such as ```` ```ponse ````, `│ --- │ Example │`, or `comn Weatherby Photography](...)`.
 *
 * Strategy:
 * - Split Markdown into atomic top-level blocks (keeping fenced code blocks intact).
 * - While `complete: false`, hold back the trailing block (currently receiving tokens)
 *   so every emitted block is fully formed and monotonic.
 * - On `complete: true`, callers emit the complete final decoded Markdown.
 */
export function extractStableStreamingMarkdown(markdown: string): string {
    if (!markdown) return '';

    const lines = markdown.split('\n');
    const blocks: Array<{ kind: 'code' | 'table' | 'other'; lines: string[] }> = [];

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];

        // Skip leading blank lines between blocks
        if (!line.trim()) {
            i += 1;
            continue;
        }

        // Atomic fenced code block
        const openMatch = line.match(/^\s*(`{3,}|~{3,})/);
        if (openMatch) {
            const fenceChar = openMatch[1][0];
            const fenceLen = openMatch[1].length;
            const closeRegex = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
            const blockLines: string[] = [line];
            i += 1;
            while (i < lines.length) {
                blockLines.push(lines[i]);
                if (closeRegex.test(lines[i])) {
                    i += 1;
                    break;
                }
                i += 1;
            }
            blocks.push({ kind: 'code', lines: blockLines });
            continue;
        }

        // Table block (consecutive lines starting with '|')
        if (line.trim().startsWith('|')) {
            const blockLines: string[] = [];
            while (i < lines.length && lines[i].trim().startsWith('|')) {
                blockLines.push(lines[i]);
                i += 1;
            }
            blocks.push({ kind: 'table', lines: blockLines });
            continue;
        }

        // Other block (heading, paragraph, list, blockquote)
        const blockLines: string[] = [];
        while (i < lines.length && lines[i].trim()) {
            if (/^\s*(`{3,}|~{3,})/.test(lines[i]) || lines[i].trim().startsWith('|')) {
                break;
            }
            blockLines.push(lines[i]);
            i += 1;
        }
        blocks.push({ kind: 'other', lines: blockLines });
    }

    if (blocks.length <= 1) return '';

    return blocks
        .slice(0, -1)
        .map((b) => b.lines.join('\n'))
        .join('\n\n')
        .trim();
}
