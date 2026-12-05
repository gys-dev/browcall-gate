# Browcall Extension

The Browcall Extension is a key component of the GPT Inner Call project. It serves as a bridge between your browser and `gpt-auto-api`, allowing for automated interactions with live AI chat platforms (**ChatGPT**, **Claude**, **Gemini**, and **Perplexity**).

## 🚀 Features

- **Platform Support**: Works with `chatgpt.com`, `claude.ai`, `gemini.google.com`, and `perplexity.ai`.
- **Bi-directional WebSocket Communication**: Receives prompts from `gpt-auto-api` (default WS port `8765`, API port `8766`) and streams extracted responses (`plain`, `markdown`, or `json`).
- **MV3 Session Persistence**: Stores active tab sessions in `chrome.storage.session` (`active-session:<tabId>`) so service-worker restarts recover pinned tabs cleanly.
- **Sequential Tab Task Queue & Locking**: Serializes requests per tab via `ContentAppAbstract.taskQueue` (120s safety timeout) and background `POLLING_SESSION` / `OCCUPIED` / `AVAILABLE` tracking.
- **React Popup UI & In-Page HUD**: Dark-themed popup (`STANDBY`, `CONNECTED`, `INACTIVE` states) plus an injected floating HUD (`#contentAppStatus`) showing connection status, ports, and `TASK RUNNING` state.

## 🛠 Installation

### 1. Build the Extension
Since this is a monorepo, you should build the extension from the root directory:

```bash
# From the project root
npm run build-extension-react
# or
yarn build-extension-react
```

This command executes `nx build-all extension`, which builds the React app, background scripts, and injection logic.

### 2. Load into Chrome
1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** (toggle in the top right).
3. Click **Load unpacked**.
4. Select the `dist/apps/extension` folder from the project root.

## 🏃 Running in Development

### Watch Mode
To automatically rebuild the extension whenever you make changes to the source code, run the following from the root directory:

```bash
npm run watch-extension-build
# or
yarn watch-extension-build
```

This will watch the `apps/extension/src` directory and trigger a rebuild on every change. After a build, you may need to click the 'Refresh' icon on the extension card in `chrome://extensions/`.

## 📁 Structure

- `src/app-ui`: React + Tailwind popup interface (`App`, `PortSetting`, `Disconnect`, `UnsupportedPage`, `useSession`, `useEventWindow`).
- `src/background.ts`: MV3 background service worker managing tab sessions (`chrome.storage.session`) and tab occupation state.
- `src/inject.ts`: Content script entry point initializing platform adapters and WebSocket reconnection.
- `src/content`: Platform adapters (`openai`, `claude`, `gemini`, `perplexity`) extending `ContentAppAbstract`.
- `src/common/html-decoder`: `DecoderPlain`, `DecoderMarkdown`, and `DecoderJson` DOM extractors.
- `manifest.json`: Extension MV3 configuration and host permissions.

## 🔧 Configuration

Ensure your `.env` file in the root or `apps/extension/.env` is correctly configured if specialized API endpoints are needed.
