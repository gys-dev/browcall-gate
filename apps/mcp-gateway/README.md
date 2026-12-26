# MCP Gateway (`@browcall/mcp-gateway`)

> Remote Model Context Protocol (MCP) Gateway server implementation following the [MCP TypeScript SDK Spec (2026-07-28)](https://modelcontextprotocol.io/docs/2026-07-28/develop/build-server#typescript).

The **MCP Gateway** acts as a remote **MCP Server & Proxy** built on Node.js, TypeScript, and Express. It enables AI Clients (like ChatGPT, Claude, or custom LLM clients) to discover and execute MCP **tools**, **resources**, and **prompts** hosted on local user machines through persistent WebSocket bridges (`@browcall/local-mcp-bridge`).

---

## 🏛 Architecture & Protocol Design

The MCP Gateway bridges HTTP/SSE client connections to local stdio/process bridges over WebSocket:

```text
 ┌────────────────────────────────────────────────────────┐
 │ MCP Client / GPT                                       │
 └───────────────────────────┬────────────────────────────┘
                             │  MCP JSON-RPC 2.0 over HTTP / SSE
                             ▼
 ┌────────────────────────────────────────────────────────┐
 │ MCP Gateway (Express + WebSocket Server)               │
 │                                                        │
 │  ├── HTTP API / SSE Endpoint (Port 8767)               │
 │  │   ├── POST/GET/DELETE /mcp (Streamable HTTP)        │
 │  │   ├── GET /sse & POST /messages (SSE Transport)     │
 │  │   └── GET /health, GET /bridges                     │
 │  │                                                     │
 │  └── WebSocket Server (Port 8768)                      │
 │      └── Bridge Manager: Map<connectionId, Bridge>     │
 └───────────────────────────┬────────────────────────────┘
                             │  Outbound WebSocket (/ws)
                             ▼
 ┌────────────────────────────────────────────────────────┐
 │ Local MCP Bridge (User Local Machine)                  │
 └───────────────────────────┬────────────────────────────┘
                             │  Stdio / Process Transport
                             ▼
 ┌────────────────────────────────────────────────────────┐
 │ Local MCP Server (e.g. filesystem, github, custom)     │
 └────────────────────────────────────────────────────────┘
```

---

## 📦 Requirements & Dependencies

In accordance with the official `@modelcontextprotocol/sdk` TypeScript specification:

- **Node.js**: v18.0.0+
- **TypeScript**: v5.0+
- **Core Dependencies**:
  - `@modelcontextprotocol/sdk`: Official MCP SDK
  - `zod`: Schema definition and input validation
  - `express`: HTTP web server
  - `ws`: WebSocket server for bridge routing

```bash
npm install express ws dotenv cors body-parser
npm install --save-dev typescript @types/node @types/express @types/ws
```

---

## ⚡ MCP Server Capabilities

Following the MCP Server specification, the Gateway supports the core MCP primitives:

| Capability | Supported | Description |
| :--- | :---: | :--- |
| **Tools** (`tools/list`, `tools/call`) | ✅ | Discovers & executes functions on remote local bridges with collision disambiguation (`<workspaceId>__<tool>`) |
| **Resources** (`resources/list`, `resources/read`) | ✅ | Reads remote file resources or static data streams |
| **Prompts** (`prompts/list`, `prompts/get`) | ✅ | Fetches parameterized prompt templates from local MCP servers |
| **Workspace-Aware Multi-Bridge Routing** | ✅ | Scopes discovery and calls via `?workspaceId=` / `x-workspace-id` (or `bridgeId` / `x-bridge-id`) across concurrent bridges |
| **Server-Sent Events (SSE)** | ✅ | Establishes persistent server-to-client event stream via `SSEServerTransport` |
| **Streamable HTTP / JSON-RPC** | ✅ | `POST/GET/DELETE /mcp` (`StreamableHTTPServerTransport` via `mcp-session-id`, plus stateless JSON-RPC POST) |

---

## 📂 Project Structure

```text
apps/mcp-gateway/
├── project.json            # Nx project configuration (build & serve targets)
├── package.json            # Package metadata & dependencies
├── tsconfig.json           # Base TypeScript configuration
├── tsconfig.app.json       # App build TypeScript configuration
└── src/
    ├── main.ts             # Server entry point (Express + WebSocket setup)
    ├── types.ts            # MCP JSON-RPC & Bridge TypeScript definitions
    ├── routes/
    │   └── mcp.ts          # Express router (/mcp, /sse, /messages, /bridges, /health)
    └── services/
        ├── bridge-manager.ts # Workspace-aware bridge registry & request correlator
        └── mcp-server.ts     # @modelcontextprotocol/sdk Server factory
```

---

## 🛠 TypeScript Server Implementation Guide

### 1. Initializing Server & Bridge Registry

The Gateway uses `BridgeManager` to track active local bridge connections and route incoming JSON-RPC requests:

```typescript
import express from 'express';
import { WebSocketServer } from 'ws';
import { BridgeManager } from './services/bridge-manager';
import { createMcpRouter } from './routes/mcp';

const app = express();
const bridgeManager = new BridgeManager();

// Mount MCP HTTP Router
app.use(createMcpRouter(bridgeManager));

// Start HTTP Server
const server = app.listen(8767, () => {
  console.log('MCP Gateway HTTP server listening on http://localhost:8767');
});

// Start WebSocket Server for Bridges
const wss = new WebSocketServer({ port: 8768 });
wss.on('connection', (ws) => {
  // Bridge registration logic...
});
```

---

## 📖 API Specification (MCP JSON-RPC 2.0)

### 1. Handshake & Initialization (`initialize`)

Clients initiate connection by sending the `initialize` method:

#### Request:
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2026-07-28",
    "capabilities": {
      "roots": { "listChanged": true },
      "sampling": {}
    },
    "clientInfo": {
      "name": "GPT-4 Client",
      "version": "1.0.0"
    }
  }
}
```

#### Response:
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2026-07-28",
    "capabilities": {
      "tools": { "listChanged": true },
      "resources": { "subscribe": true, "listChanged": true },
      "prompts": { "listChanged": true }
    },
    "serverInfo": {
      "name": "MCP Gateway",
      "version": "1.0.0"
    }
  }
}
```

---

### 2. Tool Discovery (`tools/list`)

Queries available tools registered across connected Local MCP Bridges:

#### Request:
```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/list"
}
```

#### Response:
```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "tools": [
      {
        "name": "read_file",
        "description": "Read complete text content of a file from the local workspace.",
        "inputSchema": {
          "type": "object",
          "properties": {
            "path": {
              "type": "string",
              "description": "Absolute path to the file to read"
            }
          },
          "required": ["path"]
        }
      }
    ]
  }
}
```

---

### 3. Tool Execution (`tools/call`)

Executes a tool on a local machine through the bridge router:

#### Request:
```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "read_file",
    "arguments": {
      "path": "/Users/me/project/package.json"
    }
  }
}
```

#### Response:
```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "{\n  \"name\": \"my-project\",\n  \"version\": \"1.0.0\"\n}"
      }
    ],
    "isError": false
  }
}
```

---

### 4. Gateway Diagnostics Endpoints

#### `GET /health`
Returns gateway status, connected bridge metrics, active MCP sessions, and notification counters:
```json
{
  "status": "ok",
  "service": "mcp-gateway",
  "activeBridgesCount": 1,
  "activeSessionsCount": 2,
  "toolsListChangedCount": 3,
  "bridges": [
    {
      "bridgeId": "gpt_inner_call",
      "workspaceId": "gpt_inner_call",
      "clientName": "gpt_inner_call Bridge",
      "connectedAt": "2026-08-15T15:40:47.438Z",
      "toolsCount": 14
    }
  ]
}
```

#### `GET /bridges`
Returns all registered bridges and aggregated tool list.

#### `POST /bridges/refresh-tools`
Requests matching connected bridges (optionally scoped by `?workspaceId=`, `x-workspace-id`, or JSON body `{ "workspaceId": "..." }`) to re-query `tools/list` on their local stdio MCP servers and push updated definitions back via `tools_update`:
```bash
curl -X POST "http://localhost:8767/bridges/refresh-tools?workspaceId=my_project"
```

---

## 🔄 Dynamic Tool Reload (`notifications/tools/list_changed`)

Provider URLs (`/mcp`, `/sse`, `/messages`) stay stable while tool lists update dynamically. The Gateway advertises `capabilities.tools.listChanged: true` and broadcasts `notifications/tools/list_changed` to matching active SSE and Streamable HTTP sessions whenever effective tool definitions change.

### Conditions That Trigger a Reload

**On `local-mcp-bridge` (pushes `tools_update` to Gateway):**
1. A local stdio MCP server emits JSON-RPC `notifications/tools/list_changed` (`id === undefined`).
2. A local stdio MCP server process exits while it had registered tools (`managed.tools.length > 0`).
3. The Gateway sends `{ type: "refresh_tools" }` (triggered via `POST /bridges/refresh-tools`, periodic poll, degraded-to-healthy recovery, or `toolsHash` drift detected on `pong`).
4. A Gateway-forwarded `tools/list` request refreshes `managed.tools` and detects a change.
5. The bridge reconnects over WebSocket (`ws.on('open')`), registering its latest `getAllTools()`.

*(Debounced by `150ms` and hash-deduplicated before sending `tools_update`.)*

**On `mcp-gateway` (broadcasts `notifications/tools/list_changed` to clients):**
1. Bridge connects (`registerConnection`).
2. Bridge disconnects or fails health checks (`removeConnection` after `GATEWAY_MAX_MISSED_PONGS` missed pongs).
3. Bridge sends updated tools (`updateBridgeTools` from `tools_update`, or attached directly on `pong`).

**Gateway → Bridge Health Check Loop (auto-enabled on start):**
- Sends `{ type: "ping", requestId, payload: { timestamp } }` to each connected bridge on an interval (`GATEWAY_HEALTH_INTERVAL_MS`, default `15000`).
- Each bridge replies with `{ type: "pong", requestId, payload: { timestamp, toolsCount, toolsHash } }`, updating `healthStatus` (`healthy` / `degraded` / `stale`), `latencyMs`, `missedPongs`, and `lastPongAt` in `GET /health` and `GET /bridges`.
- If `pong.payload.toolsHash` drifts from the Gateway's last known hash, or the bridge recovers from `degraded`, the Gateway immediately sends `{ type: "refresh_tools" }` so the bridge emits `tools_update`.
- Every `GATEWAY_TOOLS_POLL_INTERVAL_MS` (default `60000`), the Gateway also requests `refresh_tools` as a safety net for silent local stdio schema changes.
- After `GATEWAY_MAX_MISSED_PONGS` (default `2`) missed pongs, the Gateway terminates the stale socket and removes its tools (broadcasting `notifications/tools/list_changed`).

The Gateway computes a canonicalized SHA-256 fingerprint over sorted `{ name, description, inputSchema }` and emits only when the fingerprint actually changes:
- **Global scope (`__all__`)** → notifies active sessions with **no** `workspaceId` filter (including `<workspaceId>__<tool>` collision-prefix changes).
- **Workspace scope (`conn.workspaceId`)** → notifies only active sessions bound to that exact `workspaceId`.
- Notifications are debounced by `150ms` per session.

### Conditions That Do **Not** Trigger a Reload
- Identical `tools_update` payloads (even if tool array ordering or JSON object key ordering differs).
- Changes on workspace **B** for MCP sessions scoped to workspace **A**.
- Silent schema edits inside a local stdio MCP server that does not emit `notifications/tools/list_changed` (call `POST /bridges/refresh-tools` or restart the bridge).

> **Note (Streamable HTTP):** Server-initiated `notifications/tools/list_changed` events are delivered over the session's open `GET /mcp` SSE stream. Clients without an open listener stream still receive the latest live tool list on their next `tools/list` call.

---

## 🏃 Building & Running

```bash
# Start Gateway in development mode
yarn serve:gateway

# Build production artifact
yarn build:gateway

# Run compiled production server
yarn start:gateway --port 8767 --ws-port 8768
```

---

## 📚 References

- [Model Context Protocol Specification](https://modelcontextprotocol.io)
- [Building MCP Servers in TypeScript](https://modelcontextprotocol.io/docs/2026-07-28/develop/build-server#typescript)
- [Official TypeScript SDK Repository (`@modelcontextprotocol/sdk`)](https://github.com/modelcontextprotocol/typescript-sdk)
