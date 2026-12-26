# Provider Selector Architecture & DOM Quirks

## Key Extension Files
- Selector registry & metadata: `apps/extension/src/common/selectors/defaults.ts`
- Override persistence (`chrome.storage.local`): `apps/extension/src/common/selectors/selector-store.ts`
- Smart candidate generator & health evaluator: `apps/extension/src/common/selectors/selector-generator.ts`
- Sanitized HTML snapshot & interactive element extractor: `apps/extension/src/common/selectors/dom-inspector.ts`
- In-page Shadow DOM element picker: `apps/extension/src/content/selector-picker.ts`
- Base adapter & WS RPC handlers (`dom_inspect`, `selector_update`): `apps/extension/src/content/content.abstract.ts`
- Popup Developer Tab (`</>` toggle): `apps/extension/src/app-ui/components/DeveloperTab.tsx`
- Full Options dashboard: `apps/extension/src/options-ui/OptionsApp.tsx`

## Provider-Specific Coupling Notes

### ChatGPT (`chatgpt.com`) — `OpenAIContentApp`
- `response`: `getLastResponse()` takes the last matched element. `[data-chatgpt-assistant-response]` wraps each assistant reply inside `[data-talvt-turn-state] > [data-turn-transcript="live"] > .l0nj51Mb > [data-transcript-key^="assistant-message"] > .BQZwFn7g`.
- `lastNode`: `isResponseComplete()` resolves the turn root via `closest('[data-talvt-turn-state], [data-testid^="conversation-turn-"], article')` (plus `parentElement.parentElement` fallback), requires `data-talvt-turn-state === "complete"` when present, and searches `.turn-action-controls` outside user-message containers (`[aria-label="Copy"]`, `[data-state="closed"]`). Scope `lastNode` to `.turn-action-controls [aria-label="Copy"], .turn-action-controls [data-state="closed"]` so code-block buttons (`[data-state="closed"]`) do not falsely signal completion mid-stream.
- `ignoreClasses`: Must strip `h4[data-conversation-role="assistant"], .sr-only` and code-block sticky headers (`.sticky.select-none`).
- Composer: `form[data-chatgpt-composer]` contains `div[role="textbox"][contenteditable="true"][aria-label="Ask ChatGPT"]` and `button[type="submit"][aria-label="Send"]`.

### Claude (`claude.ai`) — `ClaudeContentApp`
- `responseArticle`: Uses `[data-perf-row="assistant"][data-perf-row-from-tail="0"]` (replaced legacy `[data-last-message="true"]`).
- Completion detection (`isResponseComplete()`): `main [role="status"]` regions may all be empty (`:not(:empty)` = 0). Completion relies on `stopButton` absence plus `data-perf-row-streaming="false"`, `[data-testid="assistant-message"][data-is-streaming="false"]`, and `completionIndicator` (`[data-testid="message-actions"]`).
- `ignoreClasses`: Strip `h3.sr-only`, `[data-testid="message-actions"]`, `[data-testid="code-block-copy"]`, `[data-chrome]`, and `.truncate.font-base [data-cds="Collapsible"]`.

### Gemini (`gemini.google.com`) — `GeminiContentApp`
- Input uses Quill inside `rich-textarea.text-input-field_textarea` (`div.ql-editor[role="textbox"][contenteditable="true"]` and `<p>`).
- Send button (`composingBtn`) is hidden when the input is blank (`.is-zero-state` shows `speech-dictation-mic-button` instead). Avoid English-only `aria-label` selectors because Gemini localizes `aria-label`s; `GeminiContentApp.start()` falls back to dispatching `Enter` if `composingBtn` is absent.
- `response`: `model-response message-content` / `message-content` (avoid relying solely on `:nth-last-child(1)` when trailing action bars exist).

### Perplexity (`perplexity.ai`) — `PerplexityContentApp`
- Uses `input`, `followUpInput`, `submitButton`, `stopButton` (array), `responseContainer`, `newThreadButton`, `searchMode`, `researchMode`, `labsMode`, and `completeIndicators` (array).

## Backend MCP Endpoints
- Direct on `gpt-auto-api`: `http://localhost:8766/mcp` (Streamable HTTP) and `/mcp/sse` + `/mcp/messages`
- Built-in on `mcp-gateway`: `http://localhost:8767/mcp` (proxies to `http://127.0.0.1:8766/v1/browser/*`)
- Registered in project configs: `.mcp.json` and `.claude/settings.local.json` (plus Antigravity plugin `.agents/plugins/browser_inspector/`).
