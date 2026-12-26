import { PromptTextSignature } from './workers/prompt-stream-worker';

export enum Host {
    PerplexityAI = 'perplexity.ai',
    ChatGPT = 'chatgpt.com',
    Gemini = 'gemini.google.com',
    Claude = 'claude.ai'
}

export type StartPayload = {
    uuid: string
    text: string;
    mode?: 'Search' | 'Research' | 'Labs';
    outputFormat?: 'plain' | 'json' | 'markdown' | 'image';
    newThread?: boolean;
    streamChunks?: string[];
    streamSignature?: PromptTextSignature;
};

export type ConnectState = 'connected' | 'connecting' | 'error' | 'disconnected'

export interface SessionPayload {
    apiPort: number
    socketPort: number
    tabId: number
    workspaceId?: string
    projectDir?: string
}
