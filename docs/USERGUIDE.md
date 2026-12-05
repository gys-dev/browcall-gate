# Browcall / GPT Inner Call — User Guide

This guide walks you through installing, running, and using **Browcall** (`gpt-inner-call`), including the Chrome Extension, GPT Auto API, MCP Gateway, Local MCP Bridge, and the `browcall` CLI.

---

## 1. Prerequisites

- **Node.js** v18+
- **Yarn** or **npm**
- **Google Chrome** (or a Chromium-based browser) for the Browcall Extension
- Optional: **ngrok** (if exposing `mcp-gateway` publicly for remote AI clients)

---

## 2. Quick Start (Recommended: `browcall` CLI)

You can run the backend services without cloning the repo using `npx`:

```bash
# Start all 3 backend services (gpt-auto-api, mcp-gateway, local-mcp-bridge)
npx @ducy23061999/browcall-cli@latest start --all --project-dir /path/to/your/project

# Or launch the interactive setup wizard
npx @ducy23061999/browcall-cli@latest interactive
```

Or install globally:

```bash
npm install -g @ducy23061999/browcall-cli
browcall start --all --project-dir /path/to/your/project
```

> **Tip:** By default, `browcall start` starts an ngrok tunnel when `mcp-gateway` is included. Pass `--no-ngrok` if you only need local access (`http://localhost:8767`).

---

## 3. Running from Source (Monorepo)

1. **Clone and install dependencies:**
   ```bash
   git clone https://github.com/gys-dev/browcall-gate.git
   cd browcall-gate
   yarn install
   ```

2. **Build the Chrome Extension:**
   ```bash
   yarn build-extension-react
   ```
   This outputs the unpacked extension to `dist/apps/extension`.

3. **Start the backend services:**
   - Option A — Build & run via CLI:
     ```bash
     yarn build:all:apps
     yarn start:cli start --all --no-ngrok
     ```
   - Option B — Run services individually in separate terminals:
     ```bash
     yarn serve          # gpt-auto-api (HTTP :8766, WS :8765)
     yarn serve:gateway  # mcp-gateway  (HTTP :8767, WS :8768)
     yarn serve:bridge   # local-mcp-bridge (connects to ws://localhost:8768)
     ```

---

## 4. Setting Up & Using the Chrome Extension

### Load the Extension in Chrome
1. Open `chrome://extensions/` in Google Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select `dist/apps/extension`.

### Supported AI Platforms
Open and sign in to any supported AI chat tab:
- **ChatGPT**: `https://chatgpt.com`
- **Claude**: `https://claude.ai`
- **Gemini**: `https://gemini.google.com`
- **Perplexity**: `https://www.perplexity.ai`

### Pinning a Tab to `gpt-auto-api`
1. Open one of the supported AI websites above.
2. Click the **Browcall Extension** icon in the Chrome toolbar.
3. In the popup (**STANDBY** state), verify the ports:
   - **Socket Port**: `8765` (must match `gpt-auto-api` `WS_PORT`)
   - **API Port**: `8766` (must match `gpt-auto-api` `HTTP_PORT`)
4. Click **Pin Tab**.
5. The popup switches to **CONNECTED / ACTIVE** (showing Tab ID, API Port, Socket Port), and an in-page **Browcall HUD** overlay appears on the page showing `CONNECTED` and a `TASK RUNNING` badge whenever a prompt is executing.
6. To detach a tab, open the popup and click **Disconnect**.

> **Multi-tab load balancing:** You can pin multiple browser tabs to the same `gpt-auto-api` instance. `gpt-auto-api` routes incoming requests to an idle tab first and queues requests per tab when all tabs are busy.

---

## 5. Using GPT Auto API (`http://localhost:8766`)

### A. OpenAI-Compatible Chat Completions
Use any OpenAI SDK or client (Cursor, LangChain, cURL):

```bash
export OPENAI_BASE_URL="http://localhost:8766/v1"
export OPENAI_API_KEY="dummy-key"
```

```bash
curl -N http://localhost:8766/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "messages": [{"role": "user", "content": "Summarize clean architecture"}],
    "outputFormat": "markdown",
    "stream": true
  }'
```

Supported `outputFormat` values: `markdown` (default), `plain`, `json`.

### B. Claude Code CLI / Anthropic Messages API
Point Claude Code CLI to `gpt-auto-api`:

```bash
export ANTHROPIC_BASE_URL="http://localhost:8766"
export ANTHROPIC_API_KEY=""
claude
```

See [Claude Code & AI Agent Guide](./CLAUDE_CODE_GUIDE.md) for detailed configuration.

### C. Live Rendering SSE Endpoint
Stream live deltas directly via `GET` or `POST`:

```bash
curl -N "http://localhost:8766/sse?prompt=Explain+event+loops&outputFormat=markdown"
```
Available paths: `/sse`, `/v1/sse`, `/v1/chat/sse`.

### D. n8n Integration
Build and link the `packages/n8n-nodes-browcall-gate` community node (`yarn add-n8n-node`), then configure the **Browcall Gate** node with Base URL `http://localhost:8766/v1`.

---

## 6. Using MCP Gateway & Local MCP Bridge (`:8767` / `:8768`)

### Configure `mcp-config.json`
Copy [`mcp-config.sample.json`](../mcp-config.sample.json) to `mcp-config.json` (or run `browcall generate-config --project-dir /path/to/project`):

```json
{
  "gatewayUrl": "ws://localhost:8768",
  "workspaceId": "my_project",
  "bridgeId": "my_project",
  "clientName": "my_project Bridge",
  "mcpServers": {
    "filesystem": {
      "command": "npm",
      "args": [
        "exec",
        "--yes",
        "@modelcontextprotocol/server-filesystem",
        "/path/to/my-project"
      ]
    }
  }
}
```

### Multi-Workspace Routing
You can connect multiple `local-mcp-bridge` processes (one per project directory) to the same `mcp-gateway`:
- Check connected bridges and workspaces: `GET http://localhost:8767/health` or `GET http://localhost:8767/bridges`
- Select a workspace in an MCP client using:
  - Query parameter: `http://localhost:8767/mcp?workspaceId=my_project` (or `/sse?workspaceId=my_project`)
  - Header: `x-workspace-id: my_project`
- When aggregating across all bridges without a workspace filter, colliding tool names (such as `read_file`) are automatically disambiguated as `<workspaceId>__read_file`.

---

## 7. CLI Reference (`browcall`)

| Command / Flag | Description |
| :--- | :--- |
| `browcall start --all` | Start `gpt-auto-api`, `mcp-gateway`, and `local-mcp-bridge` |
| `browcall start --api --gateway --bridge` | Start selected services only |
| `browcall interactive` | Launch interactive configuration & service wizard |
| `browcall generate-config --project-dir <dir>` | Generate `mcp-config.json` for `<dir>` |
| `browcall status` | Show build and process status of backend services (`--json` supported) |
| `browcall kill` / `browcall stop` | Kill running Browcall instances and release ports `8765–8768` (or target `--api`, `--gateway`, `--bridge --config <path>`) |
| `--no-kill-others` | Keep sibling services and existing `mcp-config.json` intact when running a single service |
| `--config <path>` | Explicit path to `mcp-config.json` for `local-mcp-bridge` |
| `--workspace-id`, `--bridge-id`, `--gateway-url` | Explicit overrides for `local-mcp-bridge` |
| `--port-api`, `--port-api-ws`, `--port-gateway`, `--port-ws` | Override default ports (`8766`, `8765`, `8767`, `8768`) |
| `--no-ngrok` / `--ngrok-authtoken <token>` | Disable ngrok or supply an authtoken |

---

## 7B. Desktop Control Center (`apps/desktop-app`)

Use **Browcall Desktop** to manage `gpt-auto-api`, `mcp-gateway`, and multiple `local-mcp-bridge` instances visually with background Tray mode and boot auto-start on **macOS** and **Linux**:

- **Run from source (dev mode with detached DevTools):**
  ```bash
  npm run serve:desktop
  ```
- **Build directly installable desktop packages (`dist/installers/desktop-app/`):**
  ```bash
  npm run package:desktop:mac     # Browcall-Desktop-*.dmg & .zip
  npm run package:desktop:linux   # Browcall-Desktop-*.AppImage & .deb
  ```
- **What it manages**:
  - **Services**: Start, stop, restart, configure ports/ngrok, and toggle boot auto-start (`launchd` on macOS, `systemd --user` on Linux) for `gpt-auto-api` and `mcp-gateway`.
  - **MCP Bridges**: Add multiple project directories, generate or edit `mcp-config.json` via `interface-cli`, and run each bridge concurrently against the gateway.
  - **Connections & Tools**: Inspect pinned Chrome Extension tabs (`GET /connections` on `:8766`), connected gateway bridges (`GET /bridges` on `:8767`), and searchable aggregated tools.
  - **Logs & Settings**: View live logs from `~/.browcall/logs/`, override `interface-cli` or `node` paths, enable login startup, and keep services running in the background via the System Tray.

---

## 8. Verification & Troubleshooting

- **Verify MCP Gateway & multi-bridge routing:**
  ```bash
  npx ts-node scripts/test-mcp-e2e.ts
  npx ts-node scripts/test-multi-bridge-e2e.ts
  ```
- **Extension says `DOMAIN NOT SUPPORTED` (`INACTIVE`)**: Make sure the active tab is on `chatgpt.com`, `claude.ai`, `gemini.google.com`, or `perplexity.ai`.
- **API returns `api error: no browser connected`**: Open a supported AI chat tab, click the Browcall extension icon, and click **Pin Tab** on the matching WS port (`8765` by default).
- **Port already in use**: Run `browcall kill` (or `yarn start:cli kill`) to terminate stale backend processes.
- **Extension changes not appearing**: Rebuild with `yarn build-extension-react` (or watch with `yarn watch-extension-build`) and click the reload button on the extension card in `chrome://extensions/`.
