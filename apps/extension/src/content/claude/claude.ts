import { log, sleep } from '../../common/utils';
import { setOccupied } from '../../common/dom';
import { ContentAppAbstract } from '../content.abstract';
import { Host, StartPayload } from '../../common/interface';
import { DEFAULT_SELECTORS } from '../../common/selectors';
import { DecoderPlain } from '../../common/html-decoder/decoder-plain';
import { DecoderMarkdown } from '../../common/html-decoder/decoder-markdown';
import { DecoderJson } from '../../common/html-decoder/decoder-json';
import {
    createTrailingThrottle,
    readInputText,
    resolveEditableInput,
    submitAndVerify,
} from '../common/dom-composer';

const CLAUDE_LIMIT_PATTERNS = [
    /exceed\s+(the\s+)?length\s+limit/i,
    /hit\s+(the\s+)?maximum\s+length/i,
    /message\s+limit\s+reached/i,
    /conversation\s+is\s+too\s+long/i,
];

export class ClaudeContentApp extends ContentAppAbstract {
    readonly host = Host.Claude;

    constructor() {
        super();
        this.selectors = { ...DEFAULT_SELECTORS[Host.Claude] };
    }

    removeIgnoredClasses(rootEl: Element): Element {
        const ignoreSelector = this.getSelector('ignoreClasses');
        if (!ignoreSelector) return rootEl;
        const toRemoves = rootEl.querySelectorAll(ignoreSelector);
        toRemoves.forEach(el => el.remove());
        return rootEl;
    }

    private getInput(): HTMLElement | null {
        return this.queryFirst('input') as HTMLElement | null;
    }

    private getLastResponse(): Element | null {
        const responses = this.queryAll('responseArticle');
        return responses[responses.length - 1] || null;
    }

    private getCompletionStatus(): string {
        return this.queryAll('completionStatus')
            .map((el) => el.textContent?.trim() || '')
            .filter(Boolean)
            .join(' ');
    }

    private detectLimitBanner(): string | null {
        for (const el of this.queryAll('contextLimitBanner')) {
            const txt = (el.textContent || '').trim();
            if (txt && CLAUDE_LIMIT_PATTERNS.some((re) => re.test(txt))) {
                return txt.slice(0, 240);
            }
        }
        return null;
    }

    async extractResponseText(): Promise<{ text: string; citations: any[] }> {
        const responseEl = this.getLastResponse();
        if (!responseEl) return { text: '', citations: [] };

        const filteredEl = this.removeIgnoredClasses(responseEl?.cloneNode(true) as Element);
        switch (this.outputFormat) {
            case 'markdown':
                return {
                    text: await new DecoderMarkdown().decode(filteredEl),
                    citations: [],
                };
            case 'json':
                return {
                    text: await new DecoderJson().decode(filteredEl),
                    citations: [],
                };
            case 'plain':
            default:
                return {
                    text: await new DecoderPlain().decode(filteredEl),
                    citations: [],
                };
        }
    }

    isResponseComplete(): boolean {
        const stopButton = this.queryFirst('stopButton');
        if (stopButton && !(stopButton as HTMLButtonElement).disabled) {
            return false;
        }

        const status = this.getCompletionStatus().toLowerCase();
        if (status.includes('finished the response')) {
            return true;
        }

        const lastResponse = this.getLastResponse();
        if (!lastResponse) return false;

        if (lastResponse.getAttribute('data-perf-row-streaming') === 'true') {
            return false;
        }
        const assistantMsg = lastResponse.querySelector('[data-testid="assistant-message"]');
        if (assistantMsg?.getAttribute('data-is-streaming') === 'true') {
            return false;
        }

        const completionSelector = this.getSelector('completionIndicator');
        if (completionSelector && lastResponse.querySelector(completionSelector)) {
            return true;
        }

        return (
            lastResponse.getAttribute('data-perf-row-streaming') === 'false' ||
            assistantMsg?.getAttribute('data-is-streaming') === 'false'
        );
    }

    async setMode(_mode: any): Promise<void> {
        // Claude chat mode is intentionally left unchanged for the first integration.
    }

    async start(payload: StartPayload): Promise<void> {
        this.stopped = false;
        this.outputFormat = payload.outputFormat || 'plain';

        const input = this.getInput();
        if (!input) {
            log('Claude input not found');
            this.finishTask();
            return;
        }

        const limitReason = this.detectLimitBanner();
        if (limitReason) {
            log('Claude limit banner detected before submit:', limitReason);
            this.send({
                type: 'stop',
                data: { text: `api error: claude context limit reached (${limitReason})` },
            });
            this.finishTask();
            return;
        }

        const previousCount = this.queryAll('responseArticle').length;
        const previousLastEl = this.getLastResponse();

        const submitted = await submitAndVerify({
            getInput: () => this.getInput(),
            submitSelectors: this.getSelectorList('submitButton'),
            text: payload.text,
            composerOptions: {
                worker: this.promptStreamWorker,
                streamChunks: payload.streamChunks,
                streamSignature: payload.streamSignature,
                extendTimeout: (extraMs) => this.extendTaskTimeout(extraMs),
                onProgress: (label) => setOccupied(true, label),
            },
            hasSubmittedSignal: () => {
                const current = resolveEditableInput(this.getInput());
                const cleared = Boolean(current && readInputText(current).trim().length === 0);
                const stopBtn = this.queryFirst('stopButton');
                const streaming = Boolean(stopBtn && !(stopBtn as HTMLButtonElement).disabled);
                const newCount = this.queryAll('responseArticle').length > previousCount;
                const newLast = this.getLastResponse();
                return cleared || streaming || newCount || Boolean(newLast && newLast !== previousLastEl);
            },
        });

        setOccupied(true, 'TASK RUNNING');

        if (!submitted) {
            log('Claude prompt submission could not be verified');
            this.send({ type: 'stop', data: { text: '' } });
            this.finishTask();
            return;
        }

        await sleep(200);
        this.observeClaudeResponse(previousCount, previousLastEl);
    }

    private observeClaudeResponse(previousCount = 0, previousLastEl: Element | null = null) {
        let lastLen = 0;
        let stableChecks = 0;
        let hasNewTurn = false;
        let completionPending = false;
        let completed = false;

        const evaluate = async () => {
            if (completed || completionPending) return;

            const stopButton = this.queryFirst('stopButton');
            const isGenerating = Boolean(stopButton && !(stopButton as HTMLButtonElement).disabled);
            const currentCount = this.queryAll('responseArticle').length;
            const currentLastEl = this.getLastResponse();

            if (isGenerating || currentCount > previousCount || (currentLastEl && currentLastEl !== previousLastEl)) {
                hasNewTurn = true;
            }
            if (isGenerating) {
                this.extendTaskTimeout(120_000);
            }

            if (!hasNewTurn) {
                return;
            }

            // Stream throttled text deltas while generating so SSE clients receive live progress
            const data = await this.extractResponseText();
            if (data.text && data.text.length > lastLen) {
                this.extendTaskTimeout(120_000);
                lastLen = data.text.length;
                stableChecks = 0;
                this.send({
                    type: 'answer',
                    data: {
                        text: data.text,
                        citations: data.citations,
                        complete: false,
                    },
                });
            } else if (this.isResponseComplete()) {
                stableChecks += 1;
            }

            if (this.isResponseComplete() && stableChecks >= 3) {
                completionPending = true;
                throttle.cancel();
                await sleep(500);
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
                    },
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
