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

export class GeminiContentApp extends ContentAppAbstract {
    readonly host = Host.Gemini;

    constructor() {
        super();
        this.selectors = { ...DEFAULT_SELECTORS[Host.Gemini] };
    }

    getLastResponse() {
        const key = this.outputFormat === 'image' ? 'agentBlockImage' : 'response';
        const responseEls = this.queryAll(key);
        return responseEls[responseEls.length - 1];
    }

    removeIgnoredClasses(rootEl: Element): Element {
        const ignoreSelector = this.getSelector('ignoreClasses');
        if (!ignoreSelector) return rootEl;
        const toRemoves = rootEl.querySelectorAll(ignoreSelector);
        toRemoves.forEach(el => el.remove());
        return rootEl;
    }

    async extractResponseText(): Promise<{ text: string; citations: any[] }> {
        const responseEl = this.getLastResponse();

        if (!responseEl) {
            return { text: '', citations: [] };
        }

        const filteredEl = this.removeIgnoredClasses(responseEl?.cloneNode(true) as Element);
        switch (this.outputFormat) {
            case 'markdown': {
                const markdownDecoder = new DecoderMarkdown();
                const text = await markdownDecoder.decode(filteredEl);
                return { text, citations: [] };
            }
            case 'plain': {
                const plainDecoder = new DecoderPlain();
                const text = await plainDecoder.decode(filteredEl);
                return { text, citations: [] };
            }
            case 'json': {
                const jsonDecoder = new DecoderJson();
                log("Extracting JSON response from element:", filteredEl);
                const text = await jsonDecoder.decode(filteredEl);
                return { text, citations: [] };
            }
            case 'image': {
                const imgEl = responseEl.querySelector('img') as HTMLImageElement;
                const text = imgEl?.src || '';
                return { text, citations: [] };
            }
            default: {
                log("Unknown output format, defaulting to plain text:", this.outputFormat);
                return { text: '', citations: [] };
            }
        }
    }

    isResponseComplete(): boolean {
        const composingState = this.queryFirst('composingState');
        if (composingState) {
            return false;
        }
        const lastResponse = this.getLastResponse();
        if (!lastResponse) return false;

        const container = lastResponse.closest('model-response') || lastResponse.parentElement;
        const completeSel = this.getSelector('completeIndicators');
        if (completeSel && container?.querySelector(completeSel)) {
            return true;
        }
        return Boolean((lastResponse.textContent || '').trim());
    }

    async setMode(_mode: any): Promise<void> {
        // Mode switching not used for Gemini.
    }

    private getInput(): HTMLElement | null {
        return (this.queryFirst('input') || this.queryFirst('inputP')) as HTMLElement | null;
    }

    async start(payload: StartPayload): Promise<void> {
        const { text, outputFormat } = payload;
        this.stopped = false;
        this.outputFormat = outputFormat || 'plain';

        if (!this.getInput()) {
            log('Gemini input not found');
            this.finishTask();
            return;
        }

        const previousCount = this.queryAll('response').length;
        const previousLastEl = this.getLastResponse() || null;

        const submitted = await submitAndVerify({
            getInput: () => this.getInput(),
            submitSelectors: this.getSelectorList('composingBtn'),
            text,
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
                const streaming = Boolean(this.queryFirst('composingState'));
                const newCount = this.queryAll('response').length > previousCount;
                const newLast = this.getLastResponse() || null;
                return cleared || streaming || newCount || Boolean(newLast && newLast !== previousLastEl);
            },
        });

        setOccupied(true, 'TASK RUNNING');

        if (!submitted) {
            log('Gemini prompt submission could not be verified');
            this.send({ type: 'stop', data: { text: '' } });
            this.finishTask();
            return;
        }

        log("Started observing Gemini response...");
        await sleep(200);
        this.observeGeminiResponse(previousCount, previousLastEl);
    }

    private observeGeminiResponse(previousCount = 0, previousLastEl: Element | null = null) {
        let lastLen = 0;
        let stableChecks = 0;
        let hasNewTurn = false;
        let completionPending = false;
        let completed = false;

        const evaluate = async () => {
            if (completed || completionPending) return;

            const composing = Boolean(this.queryFirst('composingState'));
            const currentCount = this.queryAll('response').length;
            const currentLastEl = this.getLastResponse() || null;

            if (composing || currentCount > previousCount || (currentLastEl && currentLastEl !== previousLastEl)) {
                hasNewTurn = true;
            }
            if (composing) {
                this.extendTaskTimeout(120_000);
            }
            if (!hasNewTurn) return;

            const data = await this.extractResponseText();
            if (data.text.length > lastLen) {
                this.extendTaskTimeout(120_000);
                lastLen = data.text.length;
                stableChecks = 0;
                this.send({
                    type: 'answer',
                    data: {
                        text: data.text,
                        complete: false,
                    }
                });
            } else if (!composing && data.text.length > 0) {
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
                if (finalData.text.length > data.text.length) {
                    lastLen = finalData.text.length;
                    this.extendTaskTimeout(120_000);
                    this.send({
                        type: 'answer',
                        data: {
                            text: finalData.text,
                            complete: false,
                        }
                    });
                    completionPending = false;
                    stableChecks = 0;
                    return;
                }
                completed = true;
                this.send({
                    type: 'answer',
                    data: {
                        text: finalData.text,
                        complete: true,
                    }
                });

                this.send({ type: 'stop' });
                this.lastText = finalData.text;
                this.observer?.disconnect();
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

    protected connect() {
        super.connect();
    }
}
