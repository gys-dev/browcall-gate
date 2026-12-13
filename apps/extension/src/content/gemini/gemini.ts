import { log, sleep } from '../../common/utils';
import { ContentAppAbstract } from '../content.abstract';
import { Host, StartPayload } from '../../common/interface';
import { DEFAULT_SELECTORS } from '../../common/selectors';
import { DecoderPlain } from '../../common/html-decoder/decoder-plain';
import { DecoderMarkdown } from '../../common/html-decoder/decoder-markdown';
import { DecoderJson } from '../../common/html-decoder/decoder-json';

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
        if (!composingState) {
            return true;
        }
        return false;
    }

    async setMode(_mode: any): Promise<void> {
        // TODO: Implement mode switching if Gemini UI supports it
        // Otherwise, leave as a no-op
    }

    async start(payload: StartPayload): Promise<void> {
        const { text, outputFormat } = payload;
        this.outputFormat = outputFormat || 'plain';
        const inputEl = (this.queryFirst('inputP') || this.queryFirst('input')) as HTMLElement | null;

        if (!inputEl) {
            log('Gemini input not found');
            this.finishTask();
            return;
        }

        const previousCount = this.queryAll('response').length;
        const previousLastEl = this.getLastResponse() || null;

        inputEl.textContent = text;
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(500); // slight delay to ensure input is registered

        const submitBtn = this.queryFirst('composingBtn') as HTMLButtonElement | null;
        log("submit", submitBtn);
        if (submitBtn) {
            submitBtn.click();
        } else {
            inputEl.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Enter',
                code: 'Enter',
                bubbles: true,
                cancelable: true,
            }));
        }
        log("Started observing Gemini response...");
        await sleep(200);
        this.observeGeminiResponse(previousCount, previousLastEl);
    }

    private observeGeminiResponse(previousCount = 0, previousLastEl: Element | null = null) {
        let lastLen = 0;
        let hasNewTurn = false;
        let completionPending = false;
        let completed = false;
        this.observer?.disconnect();
        super.observe(async (_, observerInstance) => {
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
                this.send({
                    type: 'answer',
                    data: {
                        text: data.text,
                        complete: false,
                    }
                });
            }

            if (this.isResponseComplete()) {
                completionPending = true;
                await sleep(500); // ensure all data is captured
                if (!this.isResponseComplete()) {
                    completionPending = false;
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
                observerInstance?.disconnect();
                this.finishTask();
            }
        });
    }

    protected connect() {
        super.connect();
    }
}
