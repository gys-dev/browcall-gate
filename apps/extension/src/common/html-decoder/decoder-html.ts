import { DecodedOutput, Decoder, DecoderOptions } from './base';
import { normalizeResponseDom } from './dom-normalizer';
import { sanitizeHref, sanitizeImageSrc } from './html-codec';

/**
 * Returns sanitized, normalized semantic HTML (stripped of provider chrome,
 * scripts, event handlers, hidden nodes, and unsafe link/image schemes).
 */
export class DecoderHtml implements Decoder {
    async decode(input: Element, options?: DecoderOptions): Promise<string> {
        const res = await this.decodeWithMeta(input, options);
        return res.text;
    }

    async decodeWithMeta(input: Element, options: DecoderOptions = {}): Promise<DecodedOutput> {
        if (!input) {
            return { text: '', citations: [] };
        }

        const { root, citations } = normalizeResponseDom(input, options);

        // Strip inline event handlers, styles, and internal data-bc-* markers
        const walk = [root, ...Array.from(root.querySelectorAll('*'))];
        for (const el of walk) {
            for (const attr of Array.from(el.attributes)) {
                const name = attr.name.toLowerCase();
                if (name.startsWith('on') || name.startsWith('data-bc-') || name === 'style') {
                    el.removeAttribute(attr.name);
                } else if (name === 'href') {
                    const safe = sanitizeHref(attr.value);
                    if (safe) {
                        el.setAttribute('href', safe);
                    } else {
                        el.removeAttribute(attr.name);
                    }
                } else if (name === 'src' && el.tagName === 'IMG') {
                    const safe = sanitizeImageSrc(attr.value);
                    if (safe) {
                        el.setAttribute('src', safe);
                    } else {
                        el.removeAttribute(attr.name);
                    }
                }
            }
        }

        return {
            text: root.innerHTML.trim(),
            citations,
        };
    }
}
