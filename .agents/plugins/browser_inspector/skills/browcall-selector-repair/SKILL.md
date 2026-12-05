---
name: browcall-selector-repair
description: >-
  Use this skill when a supported AI chat provider (ChatGPT, Claude, Gemini, Perplexity)
  updates its DOM/CSS classes and Browcall extension selectors break, or when asked to inspect
  a connected browser tab's HTML and update selectors via the browser_inspector MCP tools.
---

# Browcall Selector Repair & Live Tab Inspection

Diagnose broken DOM selectors on live AI chat tabs using `browser_inspector` MCP (`http://localhost:8766/mcp`), test replacements against the live page, hot-reload them to the active tab, and sync built-in defaults in the extension repository.

See [provider-selectors.md](./references/provider-selectors.md) for provider-specific DOM structures and adapter coupling rules.

## Workflow

### 1. List Connected Browser Tabs
Call `browcall_list_tabs` on `browser_inspector` (or `POST http://localhost:8766/mcp` with `tools/call`).

- Prefer targeting by `connectionId` (especially when navigating between providers in the same Chrome `tabId`).
- If `http://localhost:8766/mcp` returns `404 Cannot POST /mcp`, `gpt-auto-api` is likely running an older CLI bundle under `dist/apps/interface-cli/`:
  1. Run `yarn build:all:apps && node scripts/prepare-cli-dist.js`
  2. Restart **GPT Auto API** (and **MCP Gateway**) in the Browcall Desktop App / CLI.

### 2. Inspect Live DOM & Selector Health
Call `browcall_read_tab_html` with `{ connectionId, maxHtmlLength: 25000 }`.

- Review `health[]` for `matchCount === 0` or `validSyntax === false`.
  - Keep state-dependent zeros in mind: `composingState`/`stopButton` are `0` while idle; Gemini's `composingBtn` is hidden while input is blank (`.is-zero-state`); `response` is `0` on empty new-chat pages (`/app`).
- Inspect `interactiveElements[]` for stable attributes (`data-testid`, `aria-label`, `role`, custom tags).
- When `htmlTruncated: true`, issue scoped calls using `selector` and `includeInteractive: false`:
  - Composer area: `selector: "form"` (ChatGPT) or `selector: "input-area-v2"` (Gemini)
  - Assistant turn: `selector: "[data-chatgpt-assistant-response]"` (ChatGPT) or `selector: "[data-perf-row=\"assistant\"]"` (Claude)

### 3. Design & Live-Test Candidate Selectors
- **Prefer**: `data-testid`, `data-*` semantic attributes, `role` + `contenteditable="true"`, custom element tags (`message-content`, `gem-icon-button`), and stable IDs (`#prompt-textarea`, `#ask-input`).
- **Avoid**: Tailwind utility classes, CSS-module hashes (`_6wz0w`), and language-specific `aria-label`s when localized UIs (e.g. Vietnamese Gemini) may be active.
- Use ordered fallback arrays (`string[]`) for multi-variant fields (`input`, `composingBtn`/`submitButton`, `composingState`/`stopButton`, `response`).
- Verify every candidate live before saving using `browcall_test_tab_selectors`:
  ```json
  { "connectionId": "<id>", "candidateSelector": ["new-rule", "fallback-rule"] }
  ```
- Verify `ignoreClasses` strips screen-reader headings (`h4[data-conversation-role="assistant"]`, `h3.sr-only`), copy buttons, language badges, and action toolbars so extracted text stays clean.

### 4. Push Live Update & Sync Repo Defaults
1. Apply immediately to the running tab (persists to `chrome.storage.local` and hot-reloads the content script):
   - Call `browcall_update_tab_selectors` with `{ connectionId, selectors }` (or `{ connectionId, fieldKey, value }`).
   - Confirm all required fields in the returned `health[]` report expected `matchCount > 0`.
2. Sync durable defaults into [defaults.ts](../../../../../apps/extension/src/common/selectors/defaults.ts) (`DEFAULT_SELECTORS` and `SELECTOR_FIELD_META`).
3. If completion detection or DOM traversal changed (not just CSS selectors), update the provider adapter under `apps/extension/src/content/<provider>/`.

### 5. Verification
Run after any repository file edits:
```bash
npx tsc -p apps/extension/tsconfig.app.json --noEmit
npx vitest run apps/extension/src/common/selectors/__tests__/
yarn build-extension-react
```
If adapter `.ts` files or `defaults.ts` changed, reload the unpacked extension from `dist/apps/extension` at `chrome://extensions/` and refresh the target AI tab.
