# OpenAIContentApp Reference Patterns

Distilled architectural map of [openai.ts](../../../../apps/extension/src/content/openai/openai.ts), [content.abstract.ts](../../../../apps/extension/src/content/content.abstract.ts), and [chatgpt-detector.ts](../../../../apps/extension/src/common/context-rotation/chatgpt-detector.ts). Use this when building a new provider adapter or porting optional context-rotation features.

## 1. Method Map of `apps/extension/src/content/openai/openai.ts`

| Responsibility | Methods (Lines) | Notes for New Providers |
| :--- | :--- | :--- |
| Class & state | `OpenAIContentApp` (L43–L62) | Set `readonly host = Host.<Key>`, seed `this.selectors` from `DEFAULT_SELECTORS[this.host]`. |
| Lifecycle hooks | `init` (L64), `onDisconnected` (L75), `setupUI` (L86), `onTabSessionReady` (L93), `allowToStart` (L103) | Only needed when managing background watchers/rotation; always tear down observers & flags in `onDisconnected()`. |
| Extraction & completion | `getLastResponse` (L110), `removeIgnoredClasses` (L116), `extractResponseText` (L124), `isResponseComplete` (L161), `setMode` (L173) | Clone DOM before removing `ignoreClasses`. Match `outputFormat` (`markdown`, `plain`, `json`, optional `image`). |
| Visibility-safe DOM queries | `isInsideHiddenPane` (L188), `queryFirst` (L195), `queryAll` (L217), `getAssistantTurnElements` (L228), `isElementDisplayed` (L252) | Skips `[style*="display: none"]` and zero-rect elements when layout exists (`document.body.getBoundingClientRect().width > 0`). |
| Input resolution & streaming | `resolveEditableInput` (L269), `readInputText` (L277), `sameNormalizedText` (L285), `yieldFrame` (L290), `sameSignature` (L312), `appendLinesFragment` (L320), `clearAndSetInputText` (L340) | `STREAM_SLICE_THRESHOLD = 2_500`. Short path vs Web Worker chunked path with 3 strategies: `execCommand('insertText')`, `ClipboardEvent('paste')`, `DocumentFragment`. |
| Verified submit | `findEnabledSendButton` (L551), `submitPromptText` (L574) | Up to 3 attempts; skips re-typing if `sameSignature()` already matches; waits `2500ms` for enabled send button and `2500ms` for `hasSubmittedSignal()`. |
| Context rotation (optional) | `checkContextLimit` (L177), `waitForNextAssistantResponse` (L699), `extractAiCompactText` (L790), `runAndStoreInChatSummary` (L803), `acquireReloadContext` (L863), `waitForBlankNewChat` (L941), `waitForInputReady` (L966), `findNewChatCandidate` (L979), `triggerNewChatKeyboardShortcut` (L998), `clickNewChatButton` (L1012), `seedCompactIntoNewChat` (L1070), `notifyContextReset` (L1101), `resumePendingCompactReload` (L1134), `performSwitchAndReload` (L1185), `startPopupWatcher` (L1263) | Provider-specific: limit regexes, sidebar toggle selector, keyboard shortcut, and `targetUrl` passed to `SwitchToNewChatTab`. |
| Status & manual triggers | `getContextStatus` (L1300), `triggerManualSummary` (L1317), `triggerManualContextRotate` (L1336) | Override base stubs from `ContentAppAbstract` only when rotation is supported. |
| Task entry & response loop | `onAfterTaskComplete` (L1357), `start` (L1386), `observeOpenAIResponse` (L1482) | Baselines turn counts before submit; `reachWatchdog`; `hasNewTurn` guard; two-stage completion stability check (`500ms` + `350ms`). |

## 2. `ContentAppAbstract` Contract

Abstract members every provider **must** implement in [content.abstract.ts](../../../../apps/extension/src/content/content.abstract.ts):
- `abstract readonly host: Host;`
- `abstract extractResponseText(): Promise<{ text: string; citations: any[] }>;`
- `abstract isResponseComplete(): boolean;`
- `abstract setMode(mode: any): Promise<void>;`
- `abstract start(payload: any): Promise<void>;`

Key inherited utilities:
- `this.queryFirst(keyOrSelectors)` / `this.queryAll(key)` / `this.getSelector(key)` / `this.getSelectorList(key)` — selector-override aware (hot-reloaded via `subscribeSelectorChanges`).
- `this.promptStreamWorker` — `PromptStreamWorkerClient` for chunking & FNV-1a signature verification (`computeSignatureSync` / `prepareChunks` / `computeSignature`).
- `this.extendTaskTimeout(extraMs = 120_000)` — resets the 120s safety timer in `processQueue()`. Call this during chunked paste, streaming output, retries, and tab switching.
- `this.observe(cb)` — replaces `this.observer` with a `MutationObserver` on `document.body`.
- `this.send({ type: 'answer' | 'stop', data? })` — attaches the active `uuid` automatically.
- `this.finishTask()` — resolves the queue promise and triggers `onAfterTaskComplete()` (unless aborted) + `releaseTab()`.
- `this.sendWsRpc(requestType, responseType, payload, timeoutMs)` — correlated WS RPC for context rotation.
- `this.isSessionConnected()` / `this.isTaskBusy()` / `this.occupyTab(label)` / `this.releaseTab()`.

## 3. Critical Subtle Bugs Avoided by `OpenAIContentApp`

1. **Duplicate/hidden panes in SPAs** — React/Next/Angular chat UIs keep inactive panes in the DOM (`display: none` or 0×0 rects). Overriding `queryFirst`/`queryAll` with `isInsideHiddenPane()` prevents typing into a hidden composer or reading an old thread.
2. **jsdom compatibility in `isElementDisplayed()`** — Always guard `getBoundingClientRect()` checks with `document.body.getBoundingClientRect().width > 0` so unit tests running in layoutless jsdom do not treat every element as hidden.
3. **ProseMirror / Lexical / Quill state desync** — Setting `.textContent` directly often fails to update React/framework state, leaving the Send button disabled. Always try `execCommand('insertText')` first, then `ClipboardEvent('paste')`, then `DocumentFragment` `<p>` lines + `InputEvent('input')`.
4. **Main-thread freeze on huge prompts** — Splitting at `2_500` chars in `promptStreamWorker` and yielding via `requestAnimationFrame` (with `32ms` timer fallback for background tabs!) keeps the page responsive and prevents task timeouts.
5. **Double-submitting on slow delivery** — Track `initialAssistantCount`, `initialUserCount`, and `expectedSig`. Before retrying insertion, check `sameSignature()`. Before retrying submit, check `deliveredAnyway` (user turn appeared, assistant turn appeared, or `composingState` active).
6. **Premature truncation during thinking/tool pauses** — A single `!composingState && isResponseComplete()` check can fire between tool calls or reasoning chunks. Keep the two-stage settle (`500ms` → check growth/composing → `350ms` → check growth/composing).
7. **Emitting the previous assistant reply** — On follow-up turns, the previous turn still matches `response` and `lastNode`. Never extract or send `answer` until `hasNewTurn` becomes `true`.
8. **Restoring `outputFormat` after internal prompts** — If sending internal prompts (like `runAndStoreInChatSummary`), `waitForNextAssistantResponse` temporarily sets `this.outputFormat = 'plain'` and restores `prevFormat` in `finally`.
9. **Default `targetUrl` in `background.ts`** — `SwitchToNewChatTab` in [background.ts](../../../../apps/extension/src/background.ts) defaults `targetUrl = 'https://chatgpt.com/'`. Always pass the provider's own `targetUrl`.
10. **Teardown on WS disconnect** — Stop any `MutationObserver`s, clear debounce timers, and reset `isRotating`/`resumeHandled` in `onDisconnected()` so reconnecting starts cleanly.

## 4. Context-Limit Detector Rules (`<provider>-detector.ts`)

When implementing context-limit detection (modeled on [chatgpt-detector.ts](../../../../apps/extension/src/common/context-rotation/chatgpt-detector.ts)):
- Ignore extension UI & message/editor scopes (`#contentAppStatus`, `#browcall-selector-picker`, `#browcall-selector-flash`, user/assistant turns, composer textbox, `nav`, `aside`) so quoted error text inside a chat message never triggers a false rotation!
- Distinguish **context window full** limits from **hourly/daily rate limits** (`RATE_LIMIT_ONLY_PATTERNS`) so a rate-limit banner does not endlessly rotate tabs.
- Prefer the innermost matching element that contains an inline "New chat" button when returning `popupNewChatButton`.
- Keep `extract<Provider>DomTurns()` sorting elements with `compareDocumentPosition()` so user/assistant turns stay in document order.

## 5. Complete Repo File Checklist

Every location referencing supported `Host` values:
- `apps/extension/src/common/interface.ts` (`Host` enum)
- `apps/extension/manifest.json` (`web_accessible_resources[].matches`, `content_scripts[].matches`, `host_permissions`)
- `apps/extension/src/common/selectors/defaults.ts` (`PROVIDER_DISPLAY_NAMES`, `DEFAULT_SELECTORS`, `SELECTOR_FIELD_META`)
- `apps/extension/src/inject.ts` (`switch (appName)`)
- `apps/extension/src/app-ui/components/UnsupportedPage.tsx` (`SUPPORTED_HOSTS`)
- `apps/extension/src/options-ui/OptionsApp.tsx` (`ALL_HOSTS`, optional `findOpenProviderTab`, optional rotation config section)
- `apps/extension/src/app-ui/components/Disconnect.tsx` (optional rotation status & buttons)
- `apps/extension/src/content/<provider>/<provider>.ts` & `index.ts`
- `apps/extension/src/content/<provider>/__tests__/<provider>.spec.ts`
- Optional: `apps/extension/src/common/context-rotation/<provider>-detector.ts` + export in `index.ts`
- `docs/DESIGN.md` & `docs/USERGUIDE.md`
