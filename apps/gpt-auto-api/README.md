# GPT Auto API

GPT Auto API is the backend component of the GPT Inner Call project. It provides an OpenAI & Anthropic compatible API interface that bridges external requests to the Browcall Extension for processing.

## 🚀 Features

- **Live SSE Streaming**: Dedicated `/sse`, `/v1/sse`, and `/v1/chat/sse` endpoints (`GET` & `POST`) for real-time delta streaming (`connected`, `delta`, `stop`, `error`).
- **Claude Code & Anthropic Compatible**: Implements `POST /v1/messages` (and workspace-scoped `POST /w/:workspaceId/v1/messages`) supporting Claude Code CLI (`ANTHROPIC_BASE_URL=http://localhost:8766`), automatic hybrid workspace resolution (`/w/:workspaceId` > `x-workspace-id` > `?workspaceId=` > extracted `cwd` bridge/slug), per-connection `initialContext` caching, `json_schema` topic classifier fast-path, and CSV logging (`logs/claude-messages.csv`, `logs/claude-requests.csv`).
- **OpenAI Compatible**: Implements `POST /v1/chat/completions` (and `POST /w/:workspaceId/v1/chat/completions`) with streaming (`chat.completion.chunk`) and non-streaming JSON responses.
- **Per-Connection WebSocket Queueing**: Manages multiple pinned browser tabs independently (`ConnectionState`), picks idle/least-busy tabs, queues concurrent requests per tab (`300ms` dispatch spacing, `300s` timeout), and enforces strict `uuid` correlation.
- **Flexible Output**: Supports `markdown` (default), `plain`, and `json` output formats.

## 🛠 Installation & Running

### 1. Development Mode
To run the API with hot-reloading:

```bash
# From the project root
npm run serve
# or
yarn serve
```

The server starts by default at `http://localhost:8766`.

### 2. Production Build
To build and run the compiled version:

```bash
# Build the project
npm run build
# Start the production bundle
npm run start:api
```

## 📖 API Reference

### 1. Live Rendering SSE Endpoint (`/sse`, `/v1/sse`, `/v1/chat/sse`)

Streams real-time text updates as they render in the browser extension.

**URL**: `/sse` or `/v1/chat/sse`  
**Method**: `GET` or `POST`  
**Content-Type**: `text/event-stream`

#### Query / Body Parameters

| Parameter | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `prompt` / `q` | `string` | No* | Prompt text for single-prompt requests. |
| `messages` | `Array\|string` | No* | Array of message objects or string prompt. (*Either `prompt` or `messages` is required). |
| `outputFormat` | `string` | No | Desired format (`markdown`, `json`, `plain`). Default: `markdown`. |
| `agentFormat` | `string` | No | Agent payload metadata tag forwarded in SSE delta events. Default: `raw`. |

#### Example (cURL GET)

```bash
curl -N "http://localhost:8766/sse?prompt=Explain+quantum+physics"
```

---

### 2. Claude Code / Anthropic Messages API (`POST /v1/messages`)

Full compatibility with Claude Code CLI and Anthropic API clients.

**URL**: `/v1/messages`  
**Method**: `POST`  
**Content-Type**: `application/json`

#### Request Example (cURL)

```bash
curl -N --location 'http://localhost:8766/v1/messages' \
--header 'Content-Type: application/json' \
--data '{
  "model": "claude-3-5-sonnet-20241022",
  "messages": [
    {
      "role": "user",
      "content": "Hello Claude Code"
    }
  ],
  "stream": true
}'
```

---

### 3. Chat Completions (`POST /v1/chat/completions`)

OpenAI-compatible chat completions endpoint for AI agents (Cursor, Windsurf, LangChain, etc.).

**URL**: `/v1/chat/completions`  
**Method**: `POST`  
**Content-Type**: `application/json`

#### Request Body

| Parameter | Type | Required | Description |
| :--- | :--- | :--- | :--- |
| `messages` | `Array` | Yes | An array of message objects (`role`, `content`). |
| `outputFormat` | `string` | No | Options: `markdown`, `json`, `plain`. Default: `markdown`. |
| `stream` | `boolean` | No | Enable OpenAI SSE `chat.completion.chunk` delta streaming. |
| `model` | `string` | No | Model identifier echoed in response chunks. Default: `gpt-auto`. |

#### Request Example (cURL)

```bash
curl -N --location 'http://localhost:8766/v1/chat/completions' \
--header 'Content-Type: application/json' \
--data '{
  "messages": [
    {
      "role": "user",
      "content": "Give me random markdown"
    }
  ],
  "stream": true
}'
```

---

### 4. Health & Active Connections (`GET /health`, `GET /connections`)

Read-only inspection endpoints used by `interface-cli status` and `desktop-app`:
- `GET /health`: Returns `{ status, service, httpPort, wsPort, uptimeMs, startedAt, activeConnectionsCount, connections }`.
- `GET /connections`: Returns `{ count, connections }`, listing each pinned browser tab's `id`, WebSocket `readyState`, `contextInitialized`, `inFlightCount`, and `queuedCount`.

## ⚙️ Environment Variables & CLI Flags

Create a `.env` file in the root or `apps/gpt-auto-api/` directory:

| Variable | CLI Flag | Description | Default |
| :--- | :--- | :--- | :--- |
| `HTTP_PORT` | `--http-port <port>` | Port for the HTTP API | `8766` |
| `WS_PORT` | `--ws-port <port>` | Port for the WebSocket server | `8765` |
| `NODE_ENV` | `--node-env <env>` | Node environment | `development` |

## 🏗 Architecture

1. **Express Server**: Exposes `/v1/chat/completions`, `/v1/messages`, `/sse` (`/v1/sse`, `/v1/chat/sse`), `/health`, and `/connections` endpoints.
2. **WebSocket Server**: Manages per-connection `ConnectionState` queues and UUID-correlated callbacks to pinned Browcall Extension tabs.
3. **SSE & Telemetry Utilities**: Handles OpenAI/Anthropic/raw SSE event framing and queued CSV request logging (`logs/claude-messages.csv`, `logs/claude-requests.csv`).
