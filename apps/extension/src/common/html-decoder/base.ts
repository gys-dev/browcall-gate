import { Host } from '../interface';

export type DecoderProfile = 'default' | 'claude-code' | 'compact';

export interface DecodeCitation {
    url: string;
    label?: string;
}

export interface DecoderOptions {
    host?: Host | string;
    profile?: DecoderProfile;
    ignoreSelector?: string;
    defaultCodeLanguage?: string;
    extractCitations?: boolean;
    tableCellNewlineMode?: 'br' | 'space';
}

export interface DecodedOutput {
    text: string;
    citations: DecodeCitation[];
}

export interface Decoder {
    /**
     * Decode the given DOM Element into a formatted string representation.
     *
     * Implementations must be pure (never mutate the input Element) and return the decoded string.
     */
    decode(input: Element, options?: DecoderOptions): Promise<string>;

    /**
     * Optional rich decode returning both formatted text and extracted structured citations.
     */
    decodeWithMeta?(input: Element, options?: DecoderOptions): Promise<DecodedOutput>;
}
