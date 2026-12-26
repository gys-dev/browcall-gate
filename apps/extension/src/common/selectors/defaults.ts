import { Host } from '../interface';
import { ProviderSelectorMap, SelectorFieldMeta, SelectorValue } from './types';

export const PROVIDER_DISPLAY_NAMES: Record<Host, string> = {
    [Host.ChatGPT]: 'ChatGPT (OpenAI)',
    [Host.Claude]: 'Claude (Anthropic)',
    [Host.Gemini]: 'Gemini (Google)',
    [Host.PerplexityAI]: 'Perplexity AI',
};

export const DEFAULT_SELECTORS: Record<Host, ProviderSelectorMap> = {
    [Host.ChatGPT]: {
        response: [
            '[data-chatgpt-assistant-response]:not([style*="display: none"] *)',
            '[data-message-author-role="assistant"]:nth-last-child(1):not([style*="display: none"] *)',
        ],
        input: [
            '[data-composer-input] div[role="textbox"][contenteditable="true"]:not([style*="display: none"] *)',
            'div[role="textbox"][contenteditable="true"][aria-label="Ask ChatGPT"]:not([style*="display: none"] *)',
            '[aria-label="Ask ChatGPT"]:not([style*="display: none"] *)',
            '#prompt-textarea:not([style*="display: none"] *)',
            'div[contenteditable="true"]:not([style*="display: none"] *)',
        ],
        inputP: [
            '[data-composer-input] div[role="textbox"][contenteditable="true"]:not([style*="display: none"] *)',
            'div[role="textbox"][contenteditable="true"][aria-label="Ask ChatGPT"]:not([style*="display: none"] *)',
            'div[role="textbox"][contenteditable="true"]:not([style*="display: none"] *)',
            '#prompt-textarea p:not([style*="display: none"] *)',
        ],
        composingBtn: [
            'form[data-chatgpt-composer] button[type="submit"][aria-label="Send"]:not([style*="display: none"] *)',
            'button[data-testid="send-button"]:not([style*="display: none"] *)',
            '#composer-submit-button:not([style*="display: none"] *)',
            'button[type="submit"][aria-label="Send"]:not([style*="display: none"] *)',
            'button[aria-label="Send prompt"]:not([style*="display: none"] *)',
            'button[aria-label*="Send" i]:not([style*="display: none"] *)',
            'form[data-chatgpt-composer] button[type="submit"]:not([style*="display: none"] *)',
            'form button[type="submit"]:not([style*="display: none"] *)',
        ],
        composingState: [
            'button[data-testid="stop-button"]:not([style*="display: none"] *)',
            '[data-testid="stop-button"]:not([style*="display: none"] *)',
            'button[aria-label="Stop streaming"]:not([style*="display: none"] *)',
            'button[aria-label="Stop"]:not([style*="display: none"] *)',
            'button[aria-label*="Stop" i]:not([style*="display: none"] *)',
        ],
        lastNode: '.turn-action-controls [aria-label="Copy"]:not([style*="display: none"] *), .turn-action-controls [data-state="closed"]:not([style*="display: none"] *)',
        ignoreClasses: 'h4[data-conversation-role="assistant"], .sr-only, .bg-token-sidebar-surface-primary > :first-child, .select-none.py-1, .sticky.select-none',
        agentBlockImage: '[data-chatgpt-assistant-response] img, .agent-turn:nth-last-child(1) img',
        newChatButton: [
            'button[data-testid="create-new-chat-button"]:not([style*="display: none"] *)',
            'a[data-testid="create-new-chat-button"]:not([style*="display: none"] *)',
            'button[aria-label="New chat"]:not([style*="display: none"] *)',
            'a[aria-label="New chat"]:not([style*="display: none"] *)',
            'button[aria-label*="New chat" i]:not([style*="display: none"] *)',
            'a[aria-label*="New chat" i]:not([style*="display: none"] *)',
            'header a[href="/"]:not([style*="display: none"] *)',
            'nav a[href="/"]:not([style*="display: none"] *)',
        ],
        userMessage: [
            '[data-user-message-bubble="true"]:not([style*="display: none"] *)',
            '[data-message-author-role="user"]:not([style*="display: none"] *)',
        ],
        contextLimitBanner: [
            '[data-testid="conversation-limit-banner"]',
            'div[role="alert"]',
            '.text-token-text-error',
        ],
    },
    [Host.Claude]: {
        input: [
            'div[role="textbox"][contenteditable="true"][data-testid="chat-input"]',
            'div[role="textbox"][contenteditable="true"][aria-label="Write your prompt to Claude"]',
            '[data-testid="chat-input"]',
            '.ProseMirror[contenteditable="true"]',
        ],
        submitButton: [
            'button[data-testid="chat-input-send"]',
            'button[aria-label="Send message"]',
            'button[data-testid="send-button"]',
        ],
        stopButton: [
            'button[aria-label*="Stop" i]',
            'button[data-testid="stop-button"]',
            'cds-btn-squish',
        ],
        responseArticle: [
            '[data-perf-row="assistant"][data-perf-row-from-tail="0"]',
            '[data-perf-row="assistant"][data-last-message="true"]',
            '[data-perf-row="assistant"]',
        ],
        response: [
            '[data-perf-row="assistant"][data-perf-row-from-tail="0"] .standard-markdown',
            '[data-testid="assistant-message"] .standard-markdown',
            '[data-perf-row="assistant"][data-last-message="true"] .standard-markdown',
        ],
        completionStatus: 'main [role="status"]',
        completionIndicator: [
            '[data-testid="message-actions"]',
            '[data-is-streaming="false"]',
        ],
        ignoreClasses: 'h3.sr-only, [data-testid="message-actions"], [data-testid="code-block-copy"], [data-chrome], .truncate.font-base [data-cds="Collapsible"]',
        newChatButton: [
            'a[href="/new"]',
            'button[aria-label*="New chat" i]',
            'a[aria-label*="New chat" i]',
        ],
        contextLimitBanner: [
            'div[role="alert"]',
            '[data-testid="chat-limit-banner"]',
        ],
    },
    [Host.Gemini]: {
        response: [
            'model-response message-content',
            'message-content',
            'message-content.ng-star-inserted:nth-last-child(1)',
        ],
        input: [
            '.text-input-field_textarea .ql-editor',
            '.text-input-field_textarea',
            'rich-textarea div[role="textbox"][contenteditable="true"]',
        ],
        inputP: [
            '.text-input-field_textarea .ql-editor p',
            '.text-input-field_textarea p',
            'rich-textarea div[role="textbox"] p',
        ],
        composingBtn: [
            'button.send-button',
            'gem-icon-button.send-button button',
            'gem-icon-button.send-button',
            'button:has([data-mat-icon-name="send"])',
            '[data-mat-icon-name="send"]',
        ],
        composingState: [
            '[data-mat-icon-name="stop"]',
            'button.stop-button',
            'button:has([data-mat-icon-name="stop"])',
        ],
        completeIndicators: [
            'message-actions',
            'button[aria-label*="Copy" i]',
            'button[data-test-id="copy-button"]',
            'button[aria-label*="Good response" i]',
        ],
        ignoreClasses: '.bg-token-sidebar-surface-primary > :first-child, .select-none.py-1, .code-block-decoration, .code-block-header, button[aria-label*="Copy code" i]',
        agentBlockImage: 'model-response img, .agent-turn:nth-last-child(1) img',
    },
    [Host.PerplexityAI]: {
        input: '#ask-input',
        followUpInput: 'textarea[placeholder*="follow"]',
        submitButton: 'button[aria-label="Submit"]',
        stopButton: [
            'button[aria-label*="Stop"]',
            'button[aria-label*="Stop generating"]',
        ],
        responseContainer: '.prose',
        newThreadButton: 'button[data-testid="sidebar-new-thread"]',
        searchMode: 'radio[aria-label="Search"]',
        researchMode: 'radio[aria-label="Research"]',
        labsMode: 'radio[aria-label="Labs"]',
        completeIndicators: [
            'button[aria-label="Copy"]',
            'button[data-testid="share-button"]',
            'button[aria-label="Rewrite"]',
            'button[aria-label="Helpful"]',
        ],
    },
};

export const SELECTOR_FIELD_META: Record<Host, SelectorFieldMeta[]> = {
    [Host.ChatGPT]: [
        {
            key: 'input',
            label: 'Prompt Container',
            description: 'Main prompt editor container.',
            multiple: true,
        },
        {
            key: 'inputP',
            label: 'Prompt Text Target',
            description: 'Editable paragraph/element where prompt text is inserted.',
            multiple: true,
            required: true,
        },
        {
            key: 'composingBtn',
            label: 'Send Button',
            description: 'Button clicked to submit the prompt.',
            multiple: true,
            required: true,
        },
        {
            key: 'composingState',
            label: 'Stop / Generating Indicator',
            description: 'Element present while ChatGPT is actively streaming a response.',
            multiple: true,
            required: true,
        },
        {
            key: 'response',
            label: 'Assistant Response',
            description: 'Latest assistant message element to extract text from.',
            multiple: true,
            required: true,
        },
        {
            key: 'lastNode',
            label: 'Completion Marker',
            description: 'Child element inside the response turn indicating finished state.',
        },
        {
            key: 'ignoreClasses',
            label: 'Ignored Child Elements',
            description: 'Comma-separated selectors stripped before decoding response text.',
        },
        {
            key: 'agentBlockImage',
            label: 'Generated Image',
            description: 'Image element selector when outputFormat is image.',
        },
        {
            key: 'newChatButton',
            label: 'New Chat Button',
            description: 'Button or link clicked to start a fresh ChatGPT conversation.',
            multiple: true,
        },
        {
            key: 'userMessage',
            label: 'User Message Turn',
            description: 'User message elements used for turn counting and fallback compaction.',
            multiple: true,
        },
        {
            key: 'contextLimitBanner',
            label: 'Context Limit Banner',
            description: 'Alert or popup selectors shown when ChatGPT hits context limits.',
            multiple: true,
        },
    ],
    [Host.Claude]: [
        {
            key: 'input',
            label: 'Prompt Input',
            description: 'Ordered fallback selectors for Claude chat input.',
            multiple: true,
            required: true,
        },
        {
            key: 'submitButton',
            label: 'Send Button',
            description: 'Ordered fallback selectors for the submit button.',
            multiple: true,
            required: true,
        },
        {
            key: 'stopButton',
            label: 'Stop / Generating Button',
            description: 'Ordered fallback selectors present while Claude is generating.',
            multiple: true,
            required: true,
        },
        {
            key: 'responseArticle',
            label: 'Assistant Turn Container',
            description: 'Outer container for the latest assistant message.',
            multiple: true,
            required: true,
        },
        {
            key: 'response',
            label: 'Response Markdown Body',
            description: 'Inner markdown container inside the assistant turn.',
            multiple: true,
        },
        {
            key: 'completionStatus',
            label: 'Completion Status Region',
            description: 'ARIA status element announcing when response is finished.',
        },
        {
            key: 'completionIndicator',
            label: 'Completion Turn Marker',
            description: 'Elements inside the assistant turn indicating streaming has completed.',
            multiple: true,
            required: true,
        },
        {
            key: 'ignoreClasses',
            label: 'Ignored Child Elements',
            description: 'Selectors stripped before decoding response text.',
        },
    ],
    [Host.Gemini]: [
        {
            key: 'input',
            label: 'Prompt Container',
            description: 'Main Gemini prompt input wrapper.',
            multiple: true,
        },
        {
            key: 'inputP',
            label: 'Prompt Text Target',
            description: 'Editable paragraph element where prompt text is inserted.',
            multiple: true,
            required: true,
        },
        {
            key: 'composingBtn',
            label: 'Send Button',
            description: 'Button clicked to submit the prompt.',
            multiple: true,
            required: true,
        },
        {
            key: 'composingState',
            label: 'Stop / Generating Indicator',
            description: 'Element present while Gemini is streaming a response.',
            multiple: true,
            required: true,
        },
        {
            key: 'response',
            label: 'Assistant Response',
            description: 'Latest Gemini response message element.',
            multiple: true,
            required: true,
        },
        {
            key: 'ignoreClasses',
            label: 'Ignored Child Elements',
            description: 'Comma-separated selectors stripped before decoding response text.',
        },
        {
            key: 'agentBlockImage',
            label: 'Generated Image',
            description: 'Image element selector when outputFormat is image.',
        },
        {
            key: 'newChatButton',
            label: 'New Chat Button',
            description: 'Button or link clicked to start a fresh ChatGPT conversation.',
            multiple: true,
        },
        {
            key: 'userMessage',
            label: 'User Message Turn',
            description: 'User message elements used for turn counting and fallback compaction.',
            multiple: true,
        },
        {
            key: 'contextLimitBanner',
            label: 'Context Limit Banner',
            description: 'Alert or popup selectors shown when ChatGPT hits context limits.',
            multiple: true,
        },
    ],
    [Host.PerplexityAI]: [
        {
            key: 'input',
            label: 'Initial Prompt Input',
            description: 'Main input box for starting a new Perplexity query.',
            required: true,
        },
        {
            key: 'followUpInput',
            label: 'Follow-up Input',
            description: 'Textarea shown when continuing an existing thread.',
        },
        {
            key: 'submitButton',
            label: 'Submit Button',
            description: 'Button to submit the query.',
        },
        {
            key: 'stopButton',
            label: 'Stop / Generating Button',
            description: 'Ordered fallback selectors present while generating.',
            multiple: true,
            required: true,
        },
        {
            key: 'responseContainer',
            label: 'Response Prose Container',
            description: 'Element containing rendered answer prose and citations.',
            required: true,
        },
        {
            key: 'completeIndicators',
            label: 'Completion Action Buttons',
            description: 'Fallback selectors that appear once an answer finishes.',
            multiple: true,
            required: true,
        },
        {
            key: 'newThreadButton',
            label: 'New Thread Button',
            description: 'Sidebar button clicked before starting a new query.',
        },
        {
            key: 'searchMode',
            label: 'Search Mode Radio',
            description: 'Mode selector for Search.',
        },
        {
            key: 'researchMode',
            label: 'Research Mode Radio',
            description: 'Mode selector for Research.',
        },
        {
            key: 'labsMode',
            label: 'Labs Mode Radio',
            description: 'Mode selector for Labs.',
        },
    ],
};

export function normalizeSelectorList(value: SelectorValue | undefined): string[] {
    if (!value) return [];
    if (Array.isArray(value)) {
        return value.map((item) => item.trim()).filter(Boolean);
    }
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
}

export function joinSelectorValue(value: SelectorValue | undefined): string {
    return normalizeSelectorList(value).join(', ');
}

export function cloneSelectorValue(value: SelectorValue): SelectorValue {
    return Array.isArray(value) ? [...value] : value;
}

export function areSelectorValuesEqual(
    a: SelectorValue | undefined,
    b: SelectorValue | undefined
): boolean {
    const listA = normalizeSelectorList(a);
    const listB = normalizeSelectorList(b);
    if (listA.length !== listB.length) return false;
    return listA.every((item, idx) => item === listB[idx]);
}
