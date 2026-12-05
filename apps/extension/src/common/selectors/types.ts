import { Host } from '../interface';

export type SelectorValue = string | string[];
export type ProviderSelectorMap = Record<string, SelectorValue>;
export type SelectorOverridesByHost = Partial<Record<Host, ProviderSelectorMap>>;

export interface SelectorFieldMeta {
    key: string;
    label: string;
    description: string;
    multiple?: boolean;
    required?: boolean;
}

export interface SelectorTestResult {
    key: string;
    label: string;
    selector: SelectorValue;
    matchCount: number;
    matchedRule?: string;
    validSyntax: boolean;
    error?: string;
    sampleTag?: string;
    samplePreview?: string;
}

export interface SelectorCandidate {
    selector: string;
    reason: string;
    matchCount: number;
    score: number;
}
