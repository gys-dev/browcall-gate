import { DecoderOptions } from '../../common/html-decoder/base';
import { DecoderHtml } from '../../common/html-decoder/decoder-html';
import { DecoderJson } from '../../common/html-decoder/decoder-json';
import { DecoderMarkdown } from '../../common/html-decoder/decoder-markdown';
import { DecoderPlain } from '../../common/html-decoder/decoder-plain';
import { log } from '../../common/utils';

const markdownDecoder = new DecoderMarkdown();
const jsonDecoder = new DecoderJson();
const plainDecoder = new DecoderPlain();
const htmlDecoder = new DecoderHtml();

export function stripIgnoredElements(rootEl: Element, ignoreSelector: string): Element {
    if (!ignoreSelector) return rootEl;
    try {
        rootEl.querySelectorAll(ignoreSelector).forEach((el) => el.remove());
    } catch {
        for (const part of ignoreSelector.split(',').map((s) => s.trim()).filter(Boolean)) {
            try {
                rootEl.querySelectorAll(part).forEach((el) => el.remove());
            } catch {
                // Skip invalid selector rule
            }
        }
    }
    return rootEl;
}

export async function decodeResponseElement(
    responseEl: Element | undefined | null,
    outputFormat: string,
    ignoreSelector = '',
    fallbackToPlain = false,
    options: Omit<DecoderOptions, 'ignoreSelector'> = {}
): Promise<{ text: string; citations: any[] }> {
    if (!responseEl) {
        return { text: '', citations: [] };
    }

    if (outputFormat === 'image') {
        const imgEl = responseEl.querySelector('img') as HTMLImageElement | null;
        return { text: imgEl?.src || '', citations: [] };
    }

    const decoderOptions: DecoderOptions = {
        profile: 'claude-code',
        ...options,
        ignoreSelector,
    };

    switch (outputFormat) {
        case 'markdown':
            return markdownDecoder.decodeWithMeta(responseEl, decoderOptions);
        case 'json':
            log('Extracting JSON response from element');
            return jsonDecoder.decodeWithMeta(responseEl, decoderOptions);
        case 'plain':
            return plainDecoder.decodeWithMeta(responseEl, decoderOptions);
        case 'html':
            return htmlDecoder.decodeWithMeta(responseEl, decoderOptions);
        default:
            if (fallbackToPlain) {
                return plainDecoder.decodeWithMeta(responseEl, decoderOptions);
            }
            log('Unknown output format:', outputFormat);
            return { text: '', citations: [] };
    }
}
