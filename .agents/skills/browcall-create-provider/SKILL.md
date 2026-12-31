---
name: browcall-create-provider
description: >-
  Use this skill when adding a new AI chat web provider to the Browcall Chrome extension
  (apps/extension), modeled on OpenAIContentApp (apps/extension/src/content/openai/openai.ts).
  Covers Host registration, manifest/UI/selector wiring, building a ContentAppAbstract adapter
  with visibility-safe selectors, Web Worker chunked prompt streaming, verified submission,
  stabilized response extraction, optional context-limit detection & rotation, tests, and build verification.
---

# Browcall Create New Provider

Scaffold and wire a new AI chat provider in `apps/extension` following the production architecture of [openai.ts](../../../apps/extension/src/content/openai/openai.ts) (`OpenAIContentApp`).

- For detailed line-level patterns, edge cases, and the exact `openai.ts` method map, read [openai-reference-patterns.md](./references/openai-reference-patterns.md).
- For a ready-to-adapt `ContentAppAbstract` subclass template, copy from [provider-template.md](./examples/provider-template.md).

## Inputs to Confirm Before Editing

Gather or inspect:
1. **Provider name & PascalCase class prefix** (e.g., `DeepSeek` → `DeepSeekContentApp`, folder `apps/extension/src/content/deepseek/`).
2. **Domain(s)** for `Host` enum & `manifest.json` (e.g., `chat.deepseek.com`; note whether `www.` also exists).
3. **Target URL** for new chats (e.g., `https://chat.deepseek.com/`).
4. **Feature scope**:
   - **Standard** (default): visibility-safe queries, chunked large-prompt insertion, verified submission, stabilized streaming/extraction, `markdown`/`plain`/`json` (and optional `image`) output formats.
   - **Full parity with OpenAI** (add when the provider has conversation length limits or needs auto-rotation): `<provider>-detector.ts`, in-tab summarization loop, `new_chrome_tab` / `in_tab_new_chat` switching, pending compact reload resume, popup `MutationObserver`, and popup/options UI controls.
5. **DOM selectors** for the target site (inspect a live tab or HTML fixture; avoid Tailwind utility classes and CSS-module hashes).

## Workflow

### 1. Register the Provider Host Across the Extension

Update these files together so `Host` stays synchronized (project invariant):

1. [interface.ts](../../../apps/extension/src/common/interface.ts) — Add the enum entry using the bare domain:
   ```ts
   <HostKey> = '<domain>', // e.g. DeepSeek = 'chat.deepseek.com'
   ```
   `getApp()` in [utils.ts](../../../apps/extension/src/common/utils.ts) automatically matches exact domain, subdomain (`*.<domain>`), and prefix against `Object.values(Host)`.

2. [manifest.json](../../../apps/extension/manifest.json) — Add `"https://<domain>/*"` (plus `www.` if applicable) to **all three** arrays:
   - `web_accessible_resources[].matches`
   - `content_scripts[].matches`
   - `host_permissions`

3. [defaults.ts](../../../apps/extension/src/common/selectors/defaults.ts) — TypeScript enforces entries for every `Host` in all three `Record<Host, ...>` maps:
   - `PROVIDER_DISPLAY_NAMES`
   - `DEFAULT_SELECTORS` (ordered fallback `string[]` for multi-variant selectors; see required keys below)
   - `SELECTOR_FIELD_META`

   Minimum selector keys matching the `OpenAIContentApp` contract:
   - `input` (prompt container / editable element)
   - `inputP` (editable target where text is inserted, `required: true`)
   - `composingBtn` (send button, `required: true`)
   - `composingState` (stop/generating indicator present while streaming, `required: true`)
   - `response` (latest assistant turn body, `required: true`)
   - `lastNode` (completion marker inside the latest turn, e.g., copy/action controls)
   - `ignoreClasses` (comma-separated child selectors stripped before decoding: sr-only labels, toolbars, copy buttons)
   - `userMessage` (user turn elements for delivery detection & optional compaction)
   - Optional: `agentBlockImage` (if supporting `outputFormat === 'image'`), `newChatButton` and `contextLimitBanner` (if implementing context rotation).

4. [inject.ts](../../../apps/extension/src/inject.ts) — Import `<Provider>ContentApp` and add its `case Host.<HostKey>:` branch in `switch (appName)`.

5. [UnsupportedPage.tsx](../../../apps/extension/src/app-ui/components/UnsupportedPage.tsx) — Add `{ name: "<Display>", domain: "<domain>" }` to `SUPPORTED_HOSTS`.

6. [OptionsApp.tsx](../../../apps/extension/src/options-ui/OptionsApp.tsx):
   - Add `Host.<HostKey>` to `ALL_HOSTS`.
   - If the provider uses both `www.` and apex URLs, update `findOpenProviderTab()`.
   - If implementing context rotation, also expose the settings panel for `Host.<HostKey>` (currently gated on `selectedHost === Host.ChatGPT`).

7. **Optional (only if implementing context rotation)**:
   - [Disconnect.tsx](../../../apps/extension/src/app-ui/components/Disconnect.tsx) — Gate the Summary / Switch Tab controls on supported hosts instead of only `Host.ChatGPT`.
   - Always pass explicit `targetUrl: 'https://<domain>/'` in `SwitchToNewChatTab` messages (since [background.ts](../../../apps/extension/src/background.ts) defaults `targetUrl` to `'https://chatgpt.com/'`).

8. **Docs sync** — Update the supported host lists in [DESIGN.md](../../../docs/DESIGN.md) and [USERGUIDE.md](../../../docs/USERGUIDE.md).

### 2. Implement the Provider Adapter (`apps/extension/src/content/<provider>/`)

Create:
- `apps/extension/src/content/<provider>/<provider>.ts`
- `apps/extension/src/content/<provider>/index.ts` (`export * from './<provider>';`)

Adapt [provider-template.md](./examples/provider-template.md) and implement each layer from `OpenAIContentApp`:

1. **Class & constructor**
   - Extend `ContentAppAbstract` from [content.abstract.ts](../../../apps/extension/src/content/content.abstract.ts).
   - Set `readonly host = Host.<HostKey>;`.
   - Initialize `this.selectors = { ...DEFAULT_SELECTORS[Host.<HostKey>] };`.

2. **Visibility-aware selector helpers**
   - Implement `isElementDisplayed()` (connected, not `hidden`, computed `display !== 'none'`, `visibility !== 'hidden'`, `opacity !== '0'`, positive bounding rect when layout exists so jsdom tests still pass).
   - Implement `isInsideHiddenPane()` and override `queryFirst()` / `queryAll()` to prefer visible matches and skip hidden panes (`[style*="display: none"]`).
   - Implement `getAssistantTurnElements()` and `getLastResponse()` (dedupe across fallback selectors if needed).

3. **Prompt insertion & large-payload streaming**
   - Resolve the real editable target with `resolveEditableInput()` (handles `<textarea>`, `<input>`, and `[contenteditable="true"]` ancestors).
   - For payloads `<= 2_500` chars: clear & insert via `document.execCommand('insertText')` → fallback `ClipboardEvent('paste')` → fallback `textContent` / `DocumentFragment` `<p>` lines + `InputEvent('input')`, verifying with `sameNormalizedText()`.
   - For payloads `> 2_500` chars: reuse `this.promptStreamWorker.prepareChunks(text, 2_500)` (or `payload.streamChunks` / `payload.streamSignature`), call `this.extendTaskTimeout(120_000)` per chunk, clamp HUD progress to `99%` (`PARSING INPUT 0%..99%`) while inserting, transition to `VERIFYING INPUT...` after each loop, then `SUBMITTING...` before send-button polling, and back to `TASK RUNNING` upon entering `observeResponse()` so the badge never gets stuck at `100%`. Yield frames via `yieldFrame()` and verify with `matchesInsertedText()` (exact `sameSignature()` first, plus tail-anchor + ratio tolerance for rich-editor markdown normalization) using the 3-tier fallback:
     1. Streaming `execCommand('insertText')`
     2. Streaming chunked `ClipboardEvent('paste')`
     3. Time-sliced `DocumentFragment` insertion + final `InputEvent('input')`

4. **Safe submission & delivery verification (`submitPromptText`)**
   - Retry up to 3 attempts. On `attempt > 0`, skip re-inserting if `sameSignature(currentText, expectedSig)` already matches.
   - Wait up to `2500ms` for an enabled send button via `findEnabledSendButton(composerForm)` (fallback to `document`).
   - Click the button if found; otherwise dispatch `Enter` `keydown` + `keyup`.
   - Poll up to `2500ms` for `hasSubmittedSignal()`: input cleared, `composingState` active, new assistant turn, or new user message.
   - Only retry `Enter` if text is still sitting in the composer. Never report failure without also checking if delivery landed anyway in `start()`.

5. **Response extraction (`extractResponseText` & `isResponseComplete`)**
   - Clone `getLastResponse()` and strip `ignoreClasses` with `removeIgnoredClasses()` before decoding — never mutate the live page DOM.
   - Decode using `DecoderMarkdown`, `DecoderPlain`, `DecoderJson` (from `../../common/html-decoder/`), and handle `image` via `agentBlockImage` if supported.
   - Return `{ text: '', citations: [] }` if no response element exists.
   - `isResponseComplete()`: return `true` only when `!composingState` **and** the provider's completion marker (`lastNode` or equivalent) exists inside the latest turn's **single-response scope** (walk up `parentElement` from `getLastResponse()` and stop as soon as an ancestor holds `> 1` assistant responses — avoid brittle `parentElement.parentElement` depth assumptions).

6. **Task loop & stabilized observer (`start` & `observeResponse`)**
   - Set `this.outputFormat = outputFormat || 'plain'`.
   - Capture baseline `previousResponseCount`, `previousUserCount`, and `previousLastResponseEl` **before** calling `submitPromptText()`.
   - Handle failed submit cleanly: check `deliveredAnyway` before retrying; retry `attempt < 2` with `this.extendTaskTimeout(120_000)`; if exhausted (and rotation disabled), emit `{ type: 'stop' }` and call `this.finishTask()`.
   - Inside `observeResponse()`:
     - Use a `reachWatchdog` timer (`reachTimeoutMs` or default `15_000ms`) cleared once any user turn, assistant turn, or `composingState` appears.
     - Combine `super.observe(...)` (`MutationObserver`) with a `300ms` `setInterval` fallback so delayed renders never stall.
     - **Guard with `hasNewTurn`** before extracting so the previous turn's reply is never re-emitted.
     - Stream incremental updates (`{ type: 'answer', data: { text, complete: false } }`) only when `data.text.length > lastLen`, calling `this.extendTaskTimeout(120_000)` on progress or while `composing`.
     - Perform a **two-stage completion check** (`500ms` → re-check `composingState`, `isResponseComplete()`, length growth → `350ms` → re-check again) before sending `{ complete: true }`, `{ type: 'stop' }`, and `this.finishTask()`.
     - Respect `this.stopped` and `completed` flags at every async boundary so cancelled tasks never emit stale frames.

7. **Optional: Context-Limit Detection & Rotation**
   - Only add this when the provider shows context-full popups/banners or benefits from auto-rotation.
   - Add `apps/extension/src/common/context-rotation/<provider>-detector.ts` and export it from `apps/extension/src/common/context-rotation/index.ts`.
   - Mirror `OpenAIContentApp`'s lifecycle hooks and RPCs (`ContextCompactRequest`, `ContextReset`, `TabSwitchPrepare`, `SwitchToNewChatTab`, `GetPendingCompactReload`, `ClearPendingCompactReload`) as detailed in [openai-reference-patterns.md](./references/openai-reference-patterns.md).
   - Ensure `onDisconnected()` tears down `popupObserver`, debounce timers, and resets `isRotating` / `resumeHandled`.

### 3. Add Unit Tests

Create `apps/extension/src/content/<provider>/__tests__/<provider>.spec.ts` using `// @vitest-environment jsdom` (see [openai-context-rotation.spec.ts](../../../apps/extension/src/content/openai/__tests__/openai-context-rotation.spec.ts)).

Cover at minimum:
- Visibility filtering (`display: none` panes ignored by `queryFirst`/`queryAll`).
- Prompt insertion (short payload + `> 2_500`-char chunked payload) and `submitPromptText` verification.
- Response extraction across `plain`, `markdown`, `json` with `ignoreClasses` stripped.
- `observeResponse` does **not** emit the previous turn before a new turn appears.
- Two-stage completion check waits through brief `composingState` flicker or length growth before emitting `complete: true` + `stop`.
- Context-limit detection, in-tab summary, and tab-switch flows (if implemented).

### 4. Verify & Build

Run all checks after edits:
```bash
npx tsc -p apps/extension/tsconfig.app.json --noEmit
npx vitest run apps/extension/src/common/selectors/__tests__/ apps/extension/src/content/<provider>/__tests__/
yarn build-extension-react
```

Manual smoke check in Chrome:
1. Reload the unpacked extension from `dist/apps/extension` at `chrome://extensions/`.
2. Open `https://<domain>/`, verify the popup no longer shows `DOMAIN NOT SUPPORTED`, and connect to the API/WS ports.
3. Run the selector health test from the Options page (or `browcall_read_tab_html` if `browser_inspector` MCP is active).
4. Send a short prompt, a multi-paragraph prompt (`> 2_500` chars), and a `json`/`markdown` request; confirm clean output and `stop` completion.
