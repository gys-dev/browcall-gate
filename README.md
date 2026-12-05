# GPT Inner Call (Browcall)

<p align="center">
  <img src="https://img.shields.io/badge/Nx-143059?style=for-the-badge&logo=nx&logoColor=white" alt="Nx" />
  <img src="https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React" />
  <img src="https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Express.js-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express.js" />
  <img src="https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite" />
  <img src="https://img.shields.io/badge/Playwright-2EAD33?style=for-the-badge&logo=playwright&logoColor=white" alt="Playwright" />
  <img src="https://img.shields.io/badge/n8n-FF6D5A?style=for-the-badge&logo=n8n&logoColor=white" alt="n8n" />
  <img src="https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge" alt="License" />
</p>

GPT Inner Call is a monorepo project designed to bridge AI chat interfaces (ChatGPT, Claude, Gemini, and Perplexity), automated workflows, and local Model Context Protocol (MCP) servers.

<p align="center">
  <img src="resource/run.gif" alt="Browcall Demo">
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=c4C3Qn_EQyw" target="_blank">
    <img src="https://img.youtube.com/vi/c4C3Qn_EQyw/hqdefault.jpg" alt="Watch Browcall Demo Video" width="80%" />
  </a>
  <br/>
  <a href="https://www.youtube.com/watch?v=c4C3Qn_EQyw">▶️ <b>Watch Demo Video on YouTube</b></a>
</p>

---

## 🚀 Key Components

The project is organized as a monorepo using [Nx](https://nx.dev/):

### 🧩 Apps
- **[Browcall Extension](./apps/extension)**: Chrome Manifest V3 extension that automates live AI chat tabs (`chatgpt.com`, `claude.ai`, `gemini.google.com`, `perplexity.ai`) with a React popup UI, MV3 session persistence, and an in-page HUD.
- **[GPT Auto API](./apps/gpt-auto-api)**: Express + WebSocket server exposing OpenAI (`/v1/chat/completions`), Anthropic (`/v1/messages`), and live SSE (`/sse`, `/v1/sse`, `/v1/chat/sse`) endpoints backed by pinned browser tabs.
- **[MCP Gateway](./apps/mcp-gateway)**: Remote MCP proxy and workspace-aware router exposing Streamable HTTP (`/mcp`) and SSE (`/sse`, `/messages`) endpoints for AI clients over WebSocket connections from Local MCP Bridges.
- **[Local MCP Bridge](./apps/local-mcp-bridge)**: Lightweight Node.js/TypeScript daemon connecting local stdio MCP servers (such as `@modelcontextprotocol/server-filesystem` and `mcp-server-commands`) to the MCP Gateway via outbound WebSocket.
- **[Interface CLI](./apps/interface-cli)**: CLI launcher (`browcall`) to manage and quick-start `gpt-auto-api`, `mcp-gateway`, and `local-mcp-bridge` (with optional ngrok tunneling). Publishable to NPM as `@ducy23061999/browcall-cli`.
- **[Desktop App](./apps/desktop-app)**: Electron + React control center to manage `gpt-auto-api`, `mcp-gateway`, and multiple `local-mcp-bridge` instances via `interface-cli`, with System Tray background mode and macOS/Linux boot auto-start.

### 📦 Packages
- **[n8n-nodes-browcall-gate](./packages/n8n-nodes-browcall-gate)**: Custom n8n nodes to integrate Browcall directly into your automation workflows.
- **[Interfaces](./packages/interfaces)**: Shared TypeScript definitions and event enums (`CommuteEvent`, `ConnectWindowEnum`, `TabSession`, `WSPayload`) used across the monorepo.

### 📚 Documentation
- **[User Guide](./docs/USERGUIDE.md)**: Installation, extension setup, CLI usage, API examples, and troubleshooting.
- **[System Design & Architecture](./docs/DESIGN.md)**: Component architecture, protocol flows, MV3 persistence, WS queueing, and multi-bridge routing.
- **[Claude Code & AI Agent Guide](./docs/CLAUDE_CODE_GUIDE.md)**: Step-by-step setup for Claude Code CLI, Claude Desktop, and OpenAI-compatible agents.

---

## ⚡ MCP Architecture Flow

```text
GPT / Client
     │
     │ HTTP POST / GET (JSON-RPC 2.0 / MCP Endpoint: http://localhost:8767/mcp)
     ▼
MCP Gateway (apps/mcp-gateway)
     │
     │ Workspace-aware WebSocket routing (ws://localhost:8768)
     ▼
Local MCP Bridge(s)
     │
     │ Stdio / Child Process (JSON-RPC 2.0)
     ▼
Local MCP Server(s) (e.g., @modelcontextprotocol/server-filesystem)
```

### Workspace-aware multi-bridge routing

The MCP Gateway supports multiple Local MCP Bridge connections concurrently, including multiple bridge instances with the same `bridgeId`.

The routing model is:

```text
User / AI Request
       │
       ▼
   Workspace
       │
       ▼
     Bridge
       │
       ▼
      Tool
```

- **Workspace** identifies the project/context where an operation should run.
- **Bridge** identifies the local MCP connection that provides access to that workspace.
- **Scope** is the filesystem boundary enforced by the bridge.
- A request with an explicit `workspaceId` is routed only to bridges registered for that workspace. It never silently falls back to another workspace.
- Multiple bridge connections can belong to the same workspace, allowing duplicate bridge instances without rejecting an existing socket.
- MCP sessions can select a workspace with the `workspaceId` query parameter or `x-workspace-id` header.

Example workspace mapping:

```text
mighty-note-backend
  → mac-local-bridge
  → /Users/tranducy/Documents/Project/mighty_note_backend

gpt-inner-call
  → mac-local-bridge-1787664580312-17sl
  → /Users/tranducy/Documents/Project/gpt-inner-call
```

The execution flow is:

```text
User Request
    ↓
Workspace Resolution
    ↓
Bridge Resolution
    ↓
MCP Tool Execution
```

---

## 🛠 Tech Stack

- **Monorepo Management**: [Nx](https://nx.dev/)
- **Backend**: Node.js, Express, WebSocket (`ws`)
- **Frontend/Desktop/Extension**: React, TypeScript, Vite, Tailwind CSS, Electron
- **Integration**: n8n, Model Context Protocol (MCP)

---

## 🎬 Getting Started

### Prerequisites

- Node.js (v18+)
- Yarn or npm
- Google Chrome or Chromium-based browser (for the extension)

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/gys-dev/browcall-gate.git
   cd browcall-gate
   ```

2. **Install dependencies:**
   ```bash
   yarn install
   # or
   npm install
   ```

---

## 🏃 Running & Development

### 1. GPT Auto API & Extension
- **Start API server**:
  ```bash
  yarn serve
  ```
  Runs at `http://localhost:8766`.

- **Build Extension**:
  ```bash
  yarn build-extension-react
  ```
  Artifacts located in `dist/apps/extension`. Load as an unpacked extension in Chrome.

### 2. MCP Gateway & Local MCP Bridge
- **Start MCP Gateway**:
  ```bash
  yarn serve:gateway
  ```
  Starts HTTP server at `http://localhost:8767` and WebSocket server at `ws://localhost:8768`.

- **Start Local MCP Bridge**:
  ```bash
  yarn serve:bridge
  ```
  Connects to `ws://localhost:8768` and initializes configured local MCP servers (e.g., filesystem MCP).

- **Build Gateway & Bridge**:
  ```bash
  yarn build:gateway
  yarn build:bridge
  ```

### 3. Interface CLI (Quick-Start All Services)
- **Start all backend services via CLI**:
  ```bash
  # Build backend services & CLI
  yarn build:all:apps

  # Launch CLI (starts gpt-auto-api, mcp-gateway, local-mcp-bridge)
  yarn start:cli start --all

  # Or launch interactive menu
  yarn start:cli interactive
  ```

- **Prepare & Publish CLI to NPM**:
  ```bash
  # Prepares dist/apps/interface-cli with embedded dist artifacts
  yarn prepare:cli-dist

  # Build, prepare dist, and publish
  yarn publish:cli
  ```

### 4. Desktop Control Center (`apps/desktop-app`)
- **Run in development mode** (Electron + Vite + detached DevTools):
  ```bash
  npm run serve:desktop
  ```
- **Build standalone macOS & Linux installers** (`dist/installers/desktop-app/`):
  ```bash
  npm run package:desktop:mac     # .dmg & .zip
  npm run package:desktop:linux   # .AppImage & .deb
  ```
  See [apps/desktop-app/README.md](./apps/desktop-app/README.md) for system tray, `launchd` (macOS), and `systemd --user` (Linux) boot auto-start details.

---

## ⚙️ Local MCP Bridge Configuration

Create an `mcp-config.json` file in the root directory (see [`mcp-config.sample.json`](./mcp-config.sample.json)), or generate one automatically with `browcall generate-config --project-dir /path/to/project`:

```json
{
  "gatewayUrl": "ws://localhost:8768",
  "workspaceId": "example",
  "bridgeId": "example",
  "clientName": "example",
  "mcpServers": {
    "filesystem": {
      "command": "npm",
      "args": [
        "exec",
        "--yes",
        "@modelcontextprotocol/server-filesystem",
        "/Users/me/projects"
      ]
    },
    "mcp-server-commands": {
      "command": "/bin/zsh",
      "args": [
        "-i",
        "-c",
        "npx mcp-server-commands"
      ]
    }
  }
}
```

---

## 📖 API Documentation

### OpenAI Chat Completions
- **Endpoint**: `POST /v1/chat/completions` (Port `8766`)
- **Description**: OpenAI-compatible chat completions with optional `stream: true` (`chat.completion.chunk` SSE) and `outputFormat` (`markdown`, `plain`, `json`; default `markdown`).

### Claude Code (Anthropic Messages API)
- **Endpoint**: `POST /v1/messages` (Port `8766`)
- **Description**: Anthropic Messages API specification for Claude Code CLI integration (`ANTHROPIC_BASE_URL=http://localhost:8766`). Caches initial system/user context per browser WebSocket connection, fast-paths `json_schema` topic classifiers, and writes request/message CSV logs under `logs/`.

### Live SSE Streaming
- **Endpoint**: `GET /sse`, `POST /sse`, `/v1/sse`, or `/v1/chat/sse` (Port `8766`)
- **Description**: Real-time live rendering streaming deltas via Server-Sent Events (`connected`, `delta`, `stop`, `error`).

### GPT Auto API Health & Connections
- **Endpoints**: `GET /health`, `GET /connections` (Port `8766`)
- **Description**: Returns service uptime, HTTP/WS ports, and live pinned Chrome Extension WebSocket tab states (`id`, `readyState`, `contextInitialized`, `inFlightCount`, `queuedCount`).

### MCP Gateway
- **Endpoints**: `POST/GET/DELETE /mcp` (Streamable HTTP) & `GET /sse` + `POST /messages` (SSE transport) on Port `8767`
- **Description**: Forwards JSON-RPC 2.0 MCP requests (`tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`, `initialize`, `ping`) to connected Local MCP Bridges with workspace-aware routing.
- **Workspace selection**: `workspaceId` query parameter or `x-workspace-id` header (optional `bridgeId` / `x-bridge-id`).
- **Health Check**: `GET /health` includes active bridge and workspace summaries.
- **Connected Bridges & Tools**: `GET /bridges` returns registered bridges and disambiguated aggregated tools.

### Multi-bridge verification

The project includes end-to-end tests covering single-bridge MCP flow as well as concurrent bridge connections, duplicate bridge IDs, workspace routing, tool aggregation, and collision disambiguation:

```bash
npx ts-node scripts/test-mcp-e2e.ts
npx ts-node scripts/test-multi-bridge-e2e.ts
```

For step-by-step setup guides, see the [User Guide](./docs/USERGUIDE.md), [System Design](./docs/DESIGN.md), and [Claude Code & AI Agent Guide](./docs/CLAUDE_CODE_GUIDE.md).

---

## 🤝 Contributing

1. Follow the [Knowns Guidelines](./AGENTS.md).
2. Ensure linting passes: `npm run lint`.
3. Test your changes: `npm run test`.

---

## 📄 License

This project is licensed under the MIT License.
