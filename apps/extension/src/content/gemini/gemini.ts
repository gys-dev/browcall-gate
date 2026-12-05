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
        this.observe();
    }

    observe() {
        let lastLen = 0;
        this.observer?.disconnect();
        super.observe(async (_, observerInstance) => {
            const data = await this.extractResponseText();

            if (data.text.length > lastLen) {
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
                await sleep(500); // ensure all data is captured
                const data = await this.extractResponseText();
                this.send({
                    type: 'answer',
                    data: {
                        text: data.text,
                        complete: true,
                    }
                });

                this.send({ type: 'stop' });
                this.lastText = data.text;
                observerInstance?.disconnect();
                this.finishTask();
            }
        });
    }

    protected connect() {
        super.connect();
    }
}
