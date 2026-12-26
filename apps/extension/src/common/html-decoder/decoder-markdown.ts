import TurnDown from "turndown";
import { Decoder } from "./base";
import {gfm, tables, taskListItems, highlightedCodeBlock, strikethrough} from 'turndown-plugin-gfm';


const turndownService = new TurnDown({ codeBlockStyle: 'fenced', fence: '```' });
turndownService.use([gfm, tables, strikethrough, taskListItems, highlightedCodeBlock]);

// Preserve <pre><code> contents verbatim without escaping JSON punctuation
turndownService.addRule('fencedCodeBlockVerbatim', {
    filter: (node) => {
        return (
            node.nodeName === 'PRE' &&
            Boolean(node.querySelector('code'))
        );
    },
    replacement: (_content, node) => {
        const pre = node as HTMLElement;
        const codeEl = pre.querySelector('code');
        const className = codeEl?.getAttribute('class') || pre.getAttribute('class') || '';
        const langMatch = className.match(/language-([^\s]+)/i);
        const lang = langMatch ? langMatch[1] : '';
        const rawText = (codeEl?.textContent || pre.textContent || '').replace(/\n+$/, '');
        return `\n\n\`\`\`${lang}\n${rawText}\n\`\`\`\n\n`;
    },
});

export class DecoderMarkdown implements Decoder {
    async decode(input: Element): Promise<string> {
        try {
            if (!input) {
                return '';
            }

            // Normalize Gemini <code-block> wrappers if present
            const working = input.cloneNode(true) as Element;
            working.querySelectorAll('code-block').forEach((cb) => {
                if (!cb.querySelector('pre')) {
                    const code = cb.querySelector('code');
                    if (code) {
                        const pre = document.createElement('pre');
                        pre.appendChild(code.cloneNode(true));
                        cb.replaceWith(pre);
                    }
                }
            });

            const parseMarkdown = turndownService.turndown(working as HTMLElement);

            return parseMarkdown;
        } catch (error) {
            console.error("Error decoding markdown:", error);
            return input.textContent || '';
        }

    }


}