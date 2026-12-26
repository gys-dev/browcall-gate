import { log, sleep, cleanText } from "../../common/utils";
import { setOccupied } from "../../common/dom";
import { Citation } from "../perplexity/interface";
import { ContentAppAbstract } from "../content.abstract";
import { Host, StartPayload } from '../../common/interface';
import { DEFAULT_SELECTORS } from '../../common/selectors';
import { DecoderMarkdown } from "../../common/html-decoder/decoder-markdown";
import { DecoderPlain } from "../../common/html-decoder/decoder-plain";
import { DecoderJson } from "../../common/html-decoder/decoder-json";
import {
    createTrailingThrottle,
    readInputText,
    resolveEditableInput,
    submitAndVerify,
} from "../common/dom-composer";

export class PerplexityContentApp extends ContentAppAbstract {
    readonly host = Host.PerplexityAI;

    constructor() {
        super();
        this.selectors = { ...DEFAULT_SELECTORS[Host.PerplexityAI] };
    }

    private getLastProseContainer(): Element | null {
        const containers = this.queryAll('responseContainer');
        return containers[containers.length - 1] || this.queryFirst('responseContainer');
    }

    async extractResponseText(): Promise<{ text: string; citations: Citation[] }> {
        const prose = this.getLastProseContainer();
        if (!prose) return { text: '', citations: [] };

        const clone = prose.cloneNode(true) as HTMLElement;
        const citations: Citation[] = [];

        clone.querySelectorAll<HTMLAnchorElement>('a.citation').forEach(a => {
            const href = a.getAttribute('href');
            const label = a.getAttribute('aria-label') || undefined;

            if (href && !citations.some(c => c.url === href)) {
                citations.push({ url: href, label });
            }

            a.replaceWith(` [${citations.length}]`);
        });

        let decoded = '';
        switch (this.outputFormat) {
            case 'json':
                decoded = await new DecoderJson().decode(clone);
                break;
            case 'plain':
                decoded = await new DecoderPlain().decode(clone);
                break;
            case 'markdown':
            default:
                decoded = await new DecoderMarkdown().decode(clone);
                break;
        }

        let fullText = decoded.trim();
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

        const lastProse = this.getLastProseContainer();
        if (!lastProse) return false;

        const turnRoot = lastProse.closest('[data-testid*="answer"], article, section') || lastProse.parentElement;
        for (const sel of this.getSelectorList('completeIndicators')) {
            if (!sel) continue;
            try {
                if (turnRoot?.querySelector(sel)) {
                    return true;
                }
            } catch {
                // ignore invalid selector
            }
        }
        return Boolean(this.queryFirst('completeIndicators'));
    }

    init() {
        void this.loadSelectors();
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", () => this.setupUI());
        } else {
            this.setupUI();
        }
    }

    connect() {
        super.connect();
    }

    private getActiveInput(): HTMLElement | null {
        return (
            (this.queryFirst('followUpInput') as HTMLElement | null) ||
            (this.queryFirst('input') as HTMLElement | null)
        );
    }

    async start(payload: StartPayload) {
        const { text, mode, outputFormat, newThread, streamChunks, streamSignature } = payload;
        this.stopped = false;
        this.outputFormat = outputFormat || 'markdown';

        if (mode) await this.setMode(mode);

        // Preserve active thread by default for multi-turn harness loops; only start a new thread if explicitly requested
        if (newThread) {
            const newThreadBtn = this.queryFirst('newThreadButton') as HTMLButtonElement | null;
            newThreadBtn?.click();
            await sleep(1000);
        }

        if (!this.getActiveInput()) {
            log('Input not found');
            this.finishTask();
            return;
        }

        const previousCount = this.queryAll('responseContainer').length;
        const previousLastEl = this.getLastProseContainer();

        const submitted = await submitAndVerify({
            getInput: () => this.getActiveInput(),
            submitSelectors: this.getSelectorList('submitButton'),
            text,
            composerOptions: {
                worker: this.promptStreamWorker,
                streamChunks,
                streamSignature,
                extendTimeout: (extraMs) => this.extendTaskTimeout(extraMs),
                onProgress: (label) => setOccupied(true, label),
            },
            hasSubmittedSignal: () => {
                const current = resolveEditableInput(this.getActiveInput());
                const cleared = Boolean(current && readInputText(current).trim().length === 0);
                const stopBtn = this.queryFirst('stopButton');
                const streaming = Boolean(stopBtn && !(stopBtn as HTMLButtonElement).disabled);
                const newCount = this.queryAll('responseContainer').length > previousCount;
                const newLast = this.getLastProseContainer();
                return cleared || streaming || newCount || Boolean(newLast && newLast !== previousLastEl);
            },
        });

        setOccupied(true, 'TASK RUNNING');

        if (!submitted) {
            log('Perplexity prompt submission could not be verified');
            this.send({ type: 'stop', data: { text: '' } });
            this.finishTask();
            return;
        }

        await sleep(200);
        this.observeResponse(previousCount, previousLastEl);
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

    observeResponse(previousCount = 0, previousLastEl: Element | null = null) {
        let lastLen = 0;
        let stableChecks = 0;
        let hasNewTurn = false;
        let completionPending = false;
        let completed = false;

        const evaluate = async () => {
            if (completed || completionPending) return;

            const stopBtn = this.queryFirst('stopButton');
            const isGenerating = Boolean(stopBtn && !(stopBtn as HTMLButtonElement).disabled);
            const currentCount = this.queryAll('responseContainer').length;
            const currentLastEl = this.getLastProseContainer();

            if (isGenerating || currentCount > previousCount || (currentLastEl && currentLastEl !== previousLastEl)) {
                hasNewTurn = true;
            }
            if (isGenerating) {
                this.extendTaskTimeout(120_000);
            }
            if (!hasNewTurn) return;

            const data = await this.extractResponseText();
            if (!data.text) return;

            if (data.text.length > lastLen) {
                this.extendTaskTimeout(120_000);
                lastLen = data.text.length;
                stableChecks = 0;
                this.send({
                    type: 'answer',
                    data: {
                        text: data.text,
                        citations: data.citations,
                        complete: false,
                    }
                });
            } else if (!isGenerating) {
                stableChecks += 1;
            }

            if (this.isResponseComplete() && stableChecks >= 3) {
                completionPending = true;
                throttle.cancel();
                await sleep(450);
                if (!this.isResponseComplete()) {
                    completionPending = false;
                    stableChecks = 0;
                    return;
                }
                const finalData = await this.extractResponseText();
                if (!finalData.text) {
                    completionPending = false;
                    return;
                }
                completed = true;
                this.lastText = finalData.text;
                this.observer?.disconnect();

                this.send({
                    type: 'answer',
                    data: {
                        text: finalData.text,
                        citations: finalData.citations,
                        complete: true,
                    }
                });

                if (!this.stopped) {
                    this.stopped = true;
                    this.send({ type: 'stop' });
                }
                this.finishTask();
            }
        };

        const throttle = createTrailingThrottle(evaluate, 120);
        this.observer?.disconnect();
        super.observe(() => {
            throttle.trigger();
        });
        throttle.trigger();
    }
}
