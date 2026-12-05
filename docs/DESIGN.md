# Browcall / GPT Inner Call — System Design & Architecture

This document describes the architecture, component boundaries, communication protocols, and runtime invariants of the **GPT Inner Call (Browcall)** monorepo.

---

## 1. System Overview

Browcall bridges AI clients (OpenAI-compatible SDKs, Anthropic/Claude Code CLI, n8n workflows, and custom SSE consumers) with **live browser AI chat sessions** and **local MCP tool servers**:

1. **Browser Automation Pipeline (`gpt-auto-api` ↔ `extension`)**: Routes LLM API requests (`/v1/chat/completions`, `/v1/messages`, `/sse`) over a local WebSocket (`ws://localhost:8765`) into a Chrome Extension (MV3) controlling active tabs on ChatGPT, Claude, Gemini, or Perplexity.
2. **Remote MCP Proxy Pipeline (`mcp-gateway` ↔ `local-mcp-bridge`)**: Exposes a remote Model Context Protocol (MCP) server (`/mcp`, `/sse`) that routes JSON-RPC 2.0 tool/resource/prompt requests over outbound WebSockets (`ws://localhost:8768`) to one or more workspace-scoped Local MCP Bridges running stdio MCP servers.
3. **Unified CLI Supervisor (`interface-cli`)**: Bundles and manages `gpt-auto-api`, `mcp-gateway`, and `local-mcp-bridge` lifecycle, port cleanup, `mcp-config.json` generation, and optional ngrok tunneling.

```mermaid
flowchart LR
    subgraph Clients["External Clients & Agents"]
        OAI["OpenAI SDK / Cursor / n8n"]
        CC["Claude Code CLI"]
        MCPClient["Remote GPT / Claude Desktop / MCP Client"]
    end

    subgraph Backend["Local / Host Services"]
        API["apps/gpt-auto-api\nHTTP :8766 | WS :8765"]
        GW["apps/mcp-gateway\nHTTP :8767 | WS :8768"]
        Bridge["apps/local-mcp-bridge\nWorkspace-scoped client"]
    end

    subgraph Browser["Google Chrome (MV3)"]
        ExtBG["Extension Service Worker\n(background.ts)"]
        ExtCS["Content Script + HUD\n(inject.ts)"]
        AIWeb["chatgpt.com | claude.ai\ngemini.google.com | perplexity.ai"]
    end

    subgraph LocalTools["Local Machine"]
        StdioMCP["Local Stdio MCP Servers\n(filesystem, commands, etc.)"]
    end

    OAI -->|"POST /v1/chat/completions\nGET/POST /sse"| API
    CC -->|"POST /v1/messages"| API
    API <-->|"WebSocket :8765\n(CommuteEvent)"| ExtCS
    ExtCS <-->|"chrome.runtime\n(ConnectWindowEnum)"| ExtBG
    ExtCS <-->|"DOM Automation\nMutationObserver"| AIWeb

    MCPClient -->|"POST/GET/DELETE /mcp\nGET /sse + POST /messages"| GW
    Bridge -->|"Outbound WS :8768\n(register / request / response)"| GW
    Bridge <-->|"Stdio JSON-RPC 2.0"| StdioMCP
```

---

## 2. Monorepo Structure

| Path | Role |
| :--- | :--- |
| `apps/extension` | Chrome MV3 extension (React popup UI, background service worker, content adapters, HTML decoders) |
| `apps/gpt-auto-api` | Express HTTP API + WebSocket server bridging OpenAI/Anthropic/SSE clients to the extension |
| `apps/mcp-gateway` | Remote MCP server (`@modelcontextprotocol/sdk`) proxying requests to connected bridges |
| `apps/local-mcp-bridge` | Outbound WebSocket bridge spawning and multiplexing local stdio MCP servers |
| `apps/interface-cli` | Published CLI (`@ducy23061999/browcall-cli` / `browcall`) supervising backend processes |
| `apps/desktop-app` | Electron + React desktop control center managing services & bridges via `interface-cli` with tray and boot auto-start |
| `packages/interfaces` | Shared TypeScript enums and payload types (`CommuteEvent`, `ConnectWindowEnum`, `TabSession`, `WSPayload`) |
| `packages/n8n-nodes-browcall-gate` | Custom n8n community node targeting `gpt-auto-api` |
| `scripts/` | Build/packaging helpers (`prepare-cli-dist.js`, `n8n-nodes-browcall-gate.sh`) and E2E verification (`test-mcp-e2e.ts`, `test-multi-bridge-e2e.ts`) |

---

## 3. Shared Contracts (`packages/interfaces`)

- **`CommuteEvent`** (`packages/interfaces/src/events/commute-event.ts`):
  - `register` / `register_response`: Extension tab registration handshake with `gpt-auto-api`.
  - `chat` / `chat_response`: Prompt dispatch and streaming responses (`answer`, `stop` types over the socket).
- **`ConnectWindowEnum`** (`packages/interfaces/src/events/window-events.ts`):
  - Popup ↔ Background ↔ Content Script lifecycle messages: `SET_PORTS`, `DISCONNECT`, `DISCONNECTED`, `NEW_SESSION`, `GET_SESSION`, `GET_TAB_ID`, `POLLING_SESSION`, `OCCUPIED`, `AVAILABLE`.
- **`TabSession`** & **`WSPayload<T>`**:
  - `TabSession`: `{ tabId: number; apiPort: number; socketPort: number }`.
  - `WSPayload<T>`: `{ type: string; data?: T }`.

---

## 4. Component Design

### 4.1 Browcall Extension (`apps/extension`)

#### Supported Platforms
Configured in `apps/extension/manifest.json` and `apps/extension/src/common/interface.ts` (`Host` enum):
- **ChatGPT**: `https://chatgpt.com/*` → `OpenAIContentApp`
- **Claude**: `https://claude.ai/*` → `ClaudeContentApp`
- **Gemini**: `https://gemini.google.com/*` → `GeminiContentApp`
- **Perplexity**: `https://www.perplexity.ai/*` → `PerplexityContentApp`

#### Build Targets
Vite builds three separate bundles into `dist/apps/extension` via `nx build-all extension`:
1. `build-app` (`vite.config.mts`): React + Tailwind popup UI (`src/app-ui/app.tsx`).
2. `build-background` (`vite.background.config.mts`): MV3 service worker (`src/background.ts`).
3. `build-inject` (`vite.inject.config.mts`): Content script (`src/inject.ts`) injected at `document_idle`.

#### MV3 Session Persistence & Tab Locking
- Because MV3 service workers terminate when idle, `src/background.ts` stores active `TabSession` records in **both** an in-memory `Map<number, TabSession>` (`activeSession`) and `chrome.storage.session` under keys `active-session:<tabId>`.
- `GET_SESSION` checks `activeSession` first and falls back to `chrome.storage.session`, rehydrating memory and returning `true` to keep the async `sendResponse` channel open.
- `src/app-ui/hooks/useSession.ts` initializes session state to `null`, clears stale state when `GetSession` returns `null`, listens for `NewSession`/`Disconnected` filtered by `tabId`, and cleans up its listener on unmount/tab change.
- Concurrent requests to the same tab are serialized by:
  1. `ContentAppAbstract.taskQueue` (`apps/extension/src/content/content.abstract.ts`) with a **120,000 ms** safety timeout per task.
  2. Background `sessionMessage` tracking via `POLLING_SESSION`, `OCCUPIED`, and `AVAILABLE` events.
- On content script startup, `persistConnect()` checks `getTabSession()` and automatically reconnects the tab's WebSocket if a session was previously pinned.

#### Popup UI & In-Page HUD
- **Popup (`src/app-ui/app.tsx`)**:
  - Unsupported domain → `INACTIVE` (`UnsupportedPage`, listing all 4 supported domains).
  - Supported domain, unpinned → `STANDBY` (`PortSetting`, default Socket Port `8765`, API Port `8766`, action **Pin Tab**).
  - Supported domain, pinned → `CONNECTED` / `ACTIVE` (`Disconnect`, displaying Tab ID, API Port, Socket Port).
- **In-Page HUD (`#contentAppStatus`)**:
  - Injected into the AI chat page with `assets/inject-style.css`, displaying connection status (`CONNECTED` / `DISCONNECTED`), `PORT`, `WS`, and a `TASK RUNNING` badge (`hudOccupiedBadge`) toggled via `setOccupied()`.
  - Sends a WebSocket `{ type: "heartbeat" }` every 30s.

#### Response Extraction (`html-decoder`)
`ContentAppAbstract` implementations watch the DOM via `MutationObserver` and extract responses using `DecoderPlain`, `DecoderMarkdown` (Turndown + GFM), or `DecoderJson` depending on `outputFormat` (`plain`, `markdown`, `json`).

---

### 4.2 GPT Auto API (`apps/gpt-auto-api`)

- **Default Ports**: HTTP `8766` (`HTTP_PORT` / `--http-port`), WebSocket `8765` (`WS_PORT` / `--ws-port`).
- **Payload Limit**: `100mb` JSON/URL-encoded body limit.

#### HTTP Routes (`src/routes/index.ts`)
| Route | Methods | Purpose |
| :--- | :--- | :--- |
| `/health`, `/connections` | `GET` | Service health, uptime, ports, and live extension WebSocket connection summaries. |
| `/v1/chat/completions` | `POST` | OpenAI-compatible chat completions (`stream: true` emits `chat.completion.chunk` SSE deltas; `stream: false` returns `chat.completion` JSON). Payload capped at last `50,000` chars. |
| `/v1/messages` | `POST` | Anthropic Messages API for Claude Code CLI. Streams `message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta`, `message_stop` (or JSON when `stream: false`). |
| `/sse`, `/v1/sse`, `/v1/chat/sse` | `GET`, `POST` | Raw live-rendering SSE (`connected`, `delta`, `stop`, `error` events). Accepts `prompt`, `q`, `messages`, `outputFormat`, `agentFormat`. |

#### `outputFormat` Handling
- Validated formats in `validateChatCompletions`: `['json', 'plain', 'markdown']`.
- Default `outputFormat` across `/v1/chat/completions`, `/v1/messages`, and `/sse` is `'markdown'`.

#### WebSocket Request Scheduling & Correlation (`src/services/websocket.ts`)
- Tracks connected browser tabs individually in `connections: Map<string, ConnectionState>` (not a single global socket).
- Each `ConnectionState` owns `pendingRequests`, `finalTextMap`, `queue`, and `contextInitialized`.
- **Load Balancing & Serialization**:
  - `pickBestConnection()` prefers an idle open connection (`pendingRequests.size === 0`), otherwise selects the open connection with the smallest `pendingRequests.size + queue.length`.
  - A given browser connection executes **one in-flight request at a time**; additional requests wait in that connection's FIFO `queue` and dispatch `300 ms` (`NEXT_DISPATCH_DELAY_MS`) after the prior request finishes.
  - Per-request timeout: `300,000 ms` (`REQUEST_TIMEOUT_MS`).
- **Strict UUID Correlation**: Incoming WS frames (`answer` / `stop`) must match `msgUuid === targetUuid`; stray/late frames from finished requests are ignored.
- **Client Disconnect Cancellation**: Express `res.on('close', ...)` invokes `wsServer.cancelRequest(uuid)` to abort in-flight or queued requests.

#### Claude Code Optimizations & Telemetry (`src/routes/api/messages.v1.ts`)
- **Initial Context Caching**: Sends `initialContext: { system, initialUser }` on the first request for a `ConnectionState` (`!state.contextInitialized`), then forwards only the latest user turn (`lastUserText`) on subsequent turns since the browser tab retains conversation history.
- **Topic Classifier Fast-Path**: Requests with `output_config.format.type === 'json_schema'` return an immediate synthetic response (`{ isNewTopic: false, title: null }`) without occupying the browser tab.
- **CSV Logging**: Writes `logs/claude-messages.csv` and `logs/claude-requests.csv` via queued async file appends (`src/utils/claude-message-csv.ts`).

---

### 4.3 MCP Gateway (`apps/mcp-gateway`) & Local MCP Bridge (`apps/local-mcp-bridge`)

#### Protocol & Transports (`apps/mcp-gateway`)
- **HTTP Port**: `8767` (`GATEWAY_HTTP_PORT` / `--port`).
- **WebSocket Port**: `8768` (`GATEWAY_WS_PORT` / `--ws-port`).
- **Endpoints (`src/routes/mcp.ts`)**:
  - `POST /mcp`, `GET /mcp`, `DELETE /mcp`: Streamable HTTP (`StreamableHTTPServerTransport` keyed by `mcp-session-id`), plus stateless direct JSON-RPC `POST /mcp` forwarding (no session required for single requests).
  - `GET /sse`, `POST /messages`: Legacy/SSE MCP transport (`SSEServerTransport` keyed by `sessionId`), with direct JSON-RPC fallback on `POST /messages`.
  - `GET /health`: Reports `activeBridgesCount` and active bridge summaries (`bridgeId`, `workspaceId`, `clientName`, `connectedAt`, `toolsCount`).
  - `GET /bridges`: Lists full registered bridge metadata (`connectionId`, `bridgeId`, `workspaceId`, `tools`) and `aggregatedTools`.

#### Workspace-Aware Multi-Bridge Routing (`src/services/bridge-manager.ts`)
- **Connection Identity**: Every WebSocket registration receives a unique `connectionId` (`${bridgeId}-${timestamp}-${rand}`), allowing multiple concurrent bridges—even with identical `bridgeId`s—without evicting existing connections.
- **Workspace Scoping**: Clients specify a workspace via `?workspaceId=<id>` or `x-workspace-id: <id>` header (and optionally `?bridgeId=` / `x-bridge-id`).
  - When `workspaceId` is provided, `tools/list`, `resources/list`, `prompts/list`, and execution calls are strictly scoped to bridges matching that `workspaceId`. If none match, the gateway returns JSON-RPC error `-32001` rather than falling back to another workspace.
- **Tool Collision Disambiguation**: When multiple bridges expose a tool with the same name (e.g., `read_file`), `getAggregatedTools()` prefixes colliding tool names with `${workspaceId || bridgeId}__${toolName}` (or `${connectionId}__${toolName}` if still ambiguous) and strips the prefix during `tools/call` forwarding.
- **Execution Routing Order (`forwardRequest`)**:
  1. Explicit `workspaceId` + matching tool or prefix (`<workspaceId>__` / `<bridgeId>__`).
  2. Explicit `workspaceId` bridge lookup (fails with `-32001` if absent).
  3. Explicit `bridgeId` (when `workspaceId` is not set).
  4. Prefix match (`<workspaceId>__`, `<bridgeId>__`, `<connectionId>__`) or tool/resource/prompt ownership search across active bridges.
  5. Fallback to first active bridge (only when no workspace/bridge/tool match was specified).
- **Gateway Request Timeout**: `30,000 ms` per forwarded JSON-RPC call.

#### Local MCP Bridge (`apps/local-mcp-bridge`)
- Loads configuration from `--config <path>`, `BRIDGE_CONFIG_PATH`, or `./mcp-config.json` (falling back to a default `@modelcontextprotocol/server-filesystem` targeting `process.cwd()`).
- **Workspace & Bridge ID Resolution (`src/main.ts`)**:
  - Infers `projectDir` from the `filesystem` MCP server's last argument (if an existing absolute path) or config file directory / `process.cwd()`.
  - `sanitizeWorkspaceId()` normalizes the folder basename to lowercase snake_case (`[a-z0-9_]`).
  - `workspaceId`: `WORKSPACE_ID` env → `config.workspaceId` → `sanitizeWorkspaceId(projectDir)`.
  - `bridgeId`: `BRIDGE_ID` env → `config.bridgeId` (unless generic `'mac-local-bridge'` / `'local-mac-bridge'`, in which case it uses `resolvedWorkspaceId`).
- **Stdio Process Manager (`src/services/mcp-process.ts`)**:
  - Spawns each `mcpServers` entry with `stdio: ['pipe', 'pipe', 'pipe']`, performs MCP `initialize` (`protocolVersion: '2024-11-05'`) + `notifications/initialized`, and runs `tools/list`.
  - Routes `tools/call` to the managed server owning the tool (default timeout `1,500,000 ms` / 25 minutes).
- **Gateway Client (`src/services/gateway-client.ts`)**:
  - Connects outbound to `gatewayUrl`, registers `{ bridgeId, workspaceId, clientName, tools }`, responds to `ping` with `pong`, and automatically reconnects every `5,000 ms` on disconnect.

---

### 4.4 Interface CLI (`apps/interface-cli`)

- Published as `@ducy23061999/browcall-cli` (`browcall`, `browcall-cli`, `interface-cli` bins).
- `scripts/prepare-cli-dist.js` embeds built `gpt-auto-api`, `mcp-gateway`, `local-mcp-bridge`, `mcp-config.sample.json`, `README.md`, and `docs/` into `dist/apps/interface-cli`.
- Automatically terminates stale Browcall processes and frees bound ports (`8766`, `8765`, `8767`, `8768`) before startup unless `--no-kill-others` is passed, and only cleans up its own active child processes on supervisor exit.
- Generates `mcp-config.json` in `--project-dir` using `mcp-config.sample.json` (`--generate-config` or when starting a bridge without an existing config), honoring `--config`, `--workspace-id`, `--bridge-id`, `--client-name`, and `--gateway-url`.
- Starts an ngrok HTTP tunnel on the `mcp-gateway` port by default (`--no-ngrok` disables it) and pins an ANSI scroll-region banner (`DECSTBM`) showing the public `/mcp`, `/sse`, `/health`, and `/bridges` URLs.

---

### 4.5 Desktop App (`apps/desktop-app`)

- **Runtime**: Electron (`src/main/`) + React/Vite/Tailwind (`src/renderer/`) communicating through a strict `contextBridge` preload (`src/preload/index.ts`).
- **Dev Runner (`scripts/dev-runner.js`)**: Compiles `main.js` and `preload.js` with `esbuild`, starts Vite on `http://127.0.0.1:4310`, strips `ELECTRON_RUN_AS_NODE` from the environment, and launches Electron with `BROWCALL_DEV=1` and detached DevTools.
- **Standalone Packaging (`scripts/prepare-desktop-resources.js` + `electron-builder.yml`)**: Compiles `gpt-auto-api`, `mcp-gateway`, `local-mcp-bridge`, and `interface-cli` into self-contained single-file CommonJS bundles under `dist/apps/desktop-app-resources/interface-cli` (no external `node_modules` required inside `extraResources`) and builds macOS (`.dmg`, `.zip`) and Linux (`.AppImage`, `.deb`) installers under `dist/installers/desktop-app/`.
- **Configuration & Logs**: Stored in `~/.browcall/desktop-config.json` and `~/.browcall/logs/*.log` (with ANSI escape stripping), allowing the UI to tail logs from both GUI-spawned and OS-booted background services.
- **CLI Delegation**: Resolves `interface-cli` (override → bundled `resources/interface-cli/main.js` with Linux AppImage sync to `~/.browcall/runtime/interface-cli` → workspace `dist/apps/interface-cli/main.js` → global `browcall`) and spawns/controls `gpt-auto-api`, `mcp-gateway`, and multiple `local-mcp-bridge` profiles via `interface-cli`.
- **OS Boot Auto-Start & System Tray**:
  - **macOS**: Generates `~/Library/LaunchAgents/com.browcall.*.plist` units (`launchctl bootstrap` / `bootout` / `kickstart`) and supports Login Items.
  - **Linux**: Generates `~/.config/systemd/user/browcall-*.service` units (`systemctl --user enable --now`) with `~/.config/autostart/*.desktop` fallback.
  - **Background Tray**: Closing the main window hides to the system tray while background services keep running.
