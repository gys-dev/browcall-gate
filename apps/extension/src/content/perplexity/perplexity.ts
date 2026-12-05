import { log, sleep, cleanText } from "../../common/utils";
import { Citation } from "../perplexity/interface";
import { ContentAppAbstract } from "../content.abstract";
import { Host, StartPayload } from '../../common/interface';
import { DEFAULT_SELECTORS } from '../../common/selectors';

export class PerplexityContentApp extends ContentAppAbstract {
    readonly host = Host.PerplexityAI;

    constructor() {
        super();
        this.selectors = { ...DEFAULT_SELECTORS[Host.PerplexityAI] };
    }

    async extractResponseText(): Promise<{ text: string; citations: Citation[] }> {
        const prose = this.queryFirst('responseContainer');
        if (!prose) return { text: '', citations: [] };

        let fullText = '';
        const citations: Citation[] = [];

        prose.querySelectorAll('h2, p, ul, li').forEach(el => {
            const clone = el.cloneNode(true) as HTMLElement;

            clone.querySelectorAll<HTMLAnchorElement>('a.citation').forEach(a => {
                const href = a.getAttribute('href');
                const label = a.getAttribute('aria-label') || undefined;

                if (href && !citations.some(c => c.url === href)) {
                    citations.push({ url: href, label });
                }

                a.replaceWith(` [${citations.length}]`);
            });

            const t = clone.textContent?.trim();
            if (!t) return;

            if (el.tagName === 'H2') fullText += `\n## ${t}\n`;
            else if (el.tagName === 'LI') fullText += `• ${t}\n`;
            else fullText += `${t}\n`;
        });

        if (citations.length) {
            fullText += '\n\n--- References ---\n';
            citations.forEach((c, i) => {
                fullText += `[${i + 1}] ${c.label || c.url}\n    ${c.url}\n`;
            });
        }

        return { text: cleanText(fullText.trim()), citations };
    }

    isResponseComplete(): boolean {
        const stop = this.queryFirst('stopButton') as HTMLButtonElement | null;
        if (stop && !stop.disabled) return false;

        return Boolean(this.queryFirst('completeIndicators'));
    }

    init() {
        void this.loadSelectors();
        // Wait for page to load
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", () => this.setupUI());
        } else {
            this.setupUI();
        }
    }

    connect() {
        super.connect();
    }

    async start({ text, mode }: StartPayload) {
        this.stopped = false;

        if (mode) await this.setMode(mode);

        const newThread = this.queryFirst('newThreadButton') as HTMLButtonElement | null;
        newThread?.click();
        await sleep(1200);

        const input =
            (this.queryFirst('followUpInput') as HTMLInputElement | HTMLTextAreaElement | null) ||
            (this.queryFirst('input') as HTMLInputElement | HTMLTextAreaElement | null);

        if (!input) {
            log('Input not found');
            this.finishTask();
            return;
        }

        input.focus();
        document.execCommand('selectAll');
        document.execCommand('delete');
        document.execCommand('insertText', false, text);

        input.dispatchEvent(new InputEvent('input', { bubbles: true }));

        await sleep(300);
        input.dispatchEvent(
            new KeyboardEvent('keydown', {
                key: 'Enter',
                code: 'Enter',
                bubbles: true,
            })
        );

        this.observe();
    }

    async setMode(mode: StartPayload['mode']) {
        if (!mode) return;

        const map = {
            Search: 'searchMode',
            Research: 'researchMode',
            Labs: 'labsMode',
        } as const;

        const el = this.queryFirst(map[mode]) as HTMLInputElement | null;

        if (el && !el.checked) {
            el.click();
            await sleep(400);
        }
    }

    observe() {
        let lastLen = 0;
        this.observer?.disconnect();
        super.observe(async () => {
            const data = await this.extractResponseText();
            if (!data.text) return;

            if (data.text.length > lastLen) {
                lastLen = data.text.length;
                this.send({
                    type: 'answer',
                    data: {
                        text: data.text,
                        citations: data.citations,
                        complete: false,
                    }
                });
            }

            if (this.isResponseComplete() && data.text !== this.lastText) {
                this.lastText = data.text;
                this.observer?.disconnect();

                this.send({
                    type: 'answer',
                    data: {
                        text: data.text,
                        citations: data.citations,
                        complete: true,
                    }
                });

                if (!this.stopped) {
                    this.stopped = true;
                    this.send({ type: 'stop' });
                }
                this.finishTask();
            }
        });
    }
}
