import { DecodedOutput, Decoder, DecoderOptions } from './base';
import { normalizeResponseDom } from './dom-normalizer';
import { decodeHtmlEntities, normalizeUnicodeWhitespace } from './html-codec';

/**
 * Scan for balanced top-level JSON object ({...}) or array ([...]) inside arbitrary prose,
 * respecting double-quoted strings and backslash escapes.
 */
function extractBalancedJson(text: string): string | null {
    for (let start = 0; start < text.length; start++) {
        const open = text[start];
        if (open !== '{' && open !== '[') continue;

        const stack: string[] = [open === '{' ? '}' : ']'];
        let inString = false;
        let escaped = false;

        for (let i = start + 1; i < text.length; i++) {
            const ch = text[i];
            if (inString) {
                if (escaped) {
                    escaped = false;
                } else if (ch === '\\') {
                    escaped = true;
                } else if (ch === '"') {
                    inString = false;
                }
                continue;
            }
            if (ch === '"') {
                inString = true;
            } else if (ch === '{') {
                stack.push('}');
            } else if (ch === '[') {
                stack.push(']');
            } else if (ch === stack[stack.length - 1]) {
                stack.pop();
                if (stack.length === 0) {
                    return text.slice(start, i + 1);
                }
            }
        }
    }
    return null;
}

/**
 * String-literal-aware JSON repair pass:
 * - Normalizes smart quotes ONLY outside double-quoted strings
 * - Removes trailing commas before } or ] ONLY outside double-quoted strings
 * - Never collapses spaces or corrupts apostrophes inside JSON string values
 */
function repairJsonOutsideStrings(raw: string): string {
    let out = '';
    let inString = false;
    let escaped = false;

    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];

        if (inString) {
            out += ch;
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }

        if (ch === '"') {
            inString = true;
            out += ch;
            continue;
        }

        // Convert smart double quotes outside strings
        if (ch === '\u201C' || ch === '\u201D') {
            out += '"';
            inString = true;
            continue;
        }

        // Strip trailing commas followed only by whitespace and } or ]
        if (ch === ',') {
            let j = i + 1;
            while (j < raw.length && /\s/.test(raw[j])) j += 1;
            if (raw[j] === '}' || raw[j] === ']') {
                continue;
            }
        }

        out += ch;
    }

    return out;
}

function tryParseJson(candidate: string): { ok: true; value: unknown } | { ok: false } {
    const trimmed = candidate.trim();
    if (!trimmed) return { ok: false };

    try {
        return { ok: true, value: JSON.parse(trimmed) };
    } catch {
        // Attempt string-safe repair (trailing commas / smart quotes outside strings)
        const repaired = repairJsonOutsideStrings(trimmed);
        try {
            return { ok: true, value: JSON.parse(repaired) };
        } catch {
            // Attempt HTML entity decode only if entities appear present
            if (/&(?:#\d+|#x[0-9a-fA-F]+|quot|amp|lt|gt|apos);/.test(trimmed)) {
                const decoded = repairJsonOutsideStrings(decodeHtmlEntities(trimmed));
                try {
                    return { ok: true, value: JSON.parse(decoded) };
                } catch {
                    return { ok: false };
                }
            }
            return { ok: false };
        }
    }
}

function collectJsonCandidates(root: Element): string[] {
    const candidates: string[] = [];
    const seen = new Set<string>();
    const push = (val: string | null | undefined) => {
        if (!val) return;
        const normalized = normalizeUnicodeWhitespace(val, { preserveNewlines: true }).trim();
        if (normalized && !seen.has(normalized)) {
            seen.add(normalized);
            candidates.push(normalized);
        }
    };

    // 1. Canonical <pre data-bc-lang="json"> blocks first
    root.querySelectorAll('pre[data-bc-code-block="true"][data-bc-lang="json"] code').forEach((el) => {
        push(el.textContent);
    });

    // 2. Any other canonical code block
    root.querySelectorAll('pre[data-bc-code-block="true"] code, pre code').forEach((el) => {
        push(el.textContent);
    });

    // 3. Fenced markdown blocks inside raw text
    const fullText = normalizeUnicodeWhitespace(root.textContent || '', { preserveNewlines: true }).trim();
    const fencedRegex = /```(?:json|jsonc|json5)?\s*\n([\s\S]*?)\n```/gi;
    let match: RegExpExecArray | null;
    while ((match = fencedRegex.exec(fullText)) !== null) {
        push(match[1]);
    }

    // 4. Balanced top-level {...} or [...] inside prose
    const balanced = extractBalancedJson(fullText);
    if (balanced) {
        push(balanced);
    }

    // 5. Raw normalized text fallback
    push(fullText);

    return candidates;
}

export class DecoderJson implements Decoder {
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
            const candidates = collectJsonCandidates(root);

            for (const candidate of candidates) {
                const parsed = tryParseJson(candidate);
                if (parsed.ok) {
                    return {
                        text: JSON.stringify(parsed.value, null, 2),
                        citations,
                    };
                }
            }

            return {
                text: candidates[0] || '',
                citations,
            };
        } catch (error) {
            console.error('Error decoding JSON:', error);
            return {
                text: normalizeUnicodeWhitespace(input?.textContent || '', { preserveNewlines: true }).trim(),
                citations: [],
            };
        }
    }
}
