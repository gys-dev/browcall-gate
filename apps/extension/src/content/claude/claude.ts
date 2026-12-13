import { log, sleep } from '../../common/utils';
import { ContentAppAbstract } from '../content.abstract';
import { Host, StartPayload } from '../../common/interface';
import { DEFAULT_SELECTORS } from '../../common/selectors';
import { DecoderPlain } from '../../common/html-decoder/decoder-plain';
import { DecoderMarkdown } from '../../common/html-decoder/decoder-markdown';
import { DecoderJson } from '../../common/html-decoder/decoder-json';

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

    async extractResponseText(): Promise<{ text: string; citations: any[] }> {
        const responseEl = this.getLastResponse();
        if (!responseEl) return { text: '', citations: [] };

        const filteredEl = this.removeIgnoredClasses(responseEl?.cloneNode(true) as Element);
        log("live view: ", filteredEl);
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

    private setInputValue(input: HTMLElement, text: string) {
        input.focus();

        document.execCommand('selectAll');
        document.execCommand('delete');
        document.execCommand('insertText', false, text);

        input.dispatchEvent(new InputEvent('input', {
            bubbles: true,
            inputType: 'insertText',
            data: text,
        }));
    }

    private clickSubmit(): boolean {
        const button = this.queryFirst('submitButton') as HTMLButtonElement | null;
        if (!button || button.disabled) return false;
        button.click();
        return true;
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

        const previousCount = this.queryAll('responseArticle').length;
        const previousLastEl = this.getLastResponse();

        this.setInputValue(input, payload.text);
        await sleep(250);

        if (!this.clickSubmit()) {
            input.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Enter',
                code: 'Enter',
                bubbles: true,
                cancelable: true,
            }));
        }

        await sleep(250);
        this.observeClaudeResponse(previousCount, previousLastEl);
    }

    private observeClaudeResponse(previousCount = 0, previousLastEl: Element | null = null) {
        let lastLen = 0;
        let stableChecks = 0;
        let hasNewTurn = false;
        let completionPending = false;
        let completed = false;

        this.observer?.disconnect();
        super.observe(async () => {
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

            // Claude may expose an assistant response while it is still executing
            // tools. Ignore that intermediate content and wait for completion.
            if (!this.isResponseComplete()) {
                lastLen = 0;
                stableChecks = 0;
                return;
            }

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
                    },
                });
            } else {
                stableChecks += 1;
            }

            if (this.isResponseComplete() && stableChecks >= 4) {
                completionPending = true;
                await sleep(600);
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
                log("finalText: ", finalData.text);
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
        });
    }
}
