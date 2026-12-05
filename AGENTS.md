<!-- KNOWNS GUIDELINES START -->
# Knowns Project

This project uses **Knowns CLI** for task and documentation management.

## Before Starting

Run this command to get usage guidelines:

```bash
knowns agents guideline
```

You MUST call this at session start and follow every rule it outputs.

## Context-Specific Guidelines

Get guidelines for specific workflow stages:

```bash
# Full guidelines (all sections)
knowns agents guideline --full

# Compact (core rules + common mistakes)
knowns agents guideline --compact

# By workflow stage
knowns agents guideline --stage creation    # Creating tasks
knowns agents guideline --stage execution   # Implementing tasks
knowns agents guideline --stage completion  # Completing tasks

# Individual sections
knowns agents guideline --core       # Core rules only
knowns agents guideline --commands   # Commands reference
knowns agents guideline --mistakes   # Common mistakes
```

## Quick Commands

```bash
knowns task list --plain        # List tasks
knowns task <id> --plain        # View task
knowns doc list --plain         # List docs
knowns doc "<path>" --plain     # View doc
knowns search "query" --plain   # Search
```

**Important:** Always read the guidelines before working on tasks.
<!-- KNOWNS GUIDELINES END -->

---

## Project Overview & Documentation Map

**GPT Inner Call (Browcall)** is an Nx TypeScript monorepo connecting AI APIs/clients with live browser chat tabs and workspace-scoped local MCP servers.

Read these docs before making architectural or cross-app changes:
- **System Design & Architecture**: [docs/DESIGN.md](./docs/DESIGN.md)
- **User Guide**: [docs/USERGUIDE.md](./docs/USERGUIDE.md)
- **Claude Code & AI Agent Setup**: [docs/CLAUDE_CODE_GUIDE.md](./docs/CLAUDE_CODE_GUIDE.md)
- **Root Overview**: [README.md](./README.md)
- **Claude Workspace Rules**: [CLAUDE.md](./CLAUDE.md)

---

## Monorepo Layout

| Workspace / Path | Description | Default Ports |
| :--- | :--- | :--- |
| [apps/extension](./apps/extension/README.md) | Chrome MV3 extension (React popup, MV3 service worker, content scripts + HUD for ChatGPT, Claude, Gemini, Perplexity) | Connects to WS `8765` / API `8766` |
| [apps/gpt-auto-api](./apps/gpt-auto-api/README.md) | Express + WebSocket API (`/v1/chat/completions`, `/v1/messages`, `/sse`, `/v1/sse`, `/v1/chat/sse`) | HTTP `8766`, WS `8765` |
| [apps/mcp-gateway](./apps/mcp-gateway/README.md) | Remote MCP server (`/mcp` Streamable HTTP, `/sse` + `/messages`, `/health`, `/bridges`) | HTTP `8767`, WS `8768` |
| [apps/local-mcp-bridge](./apps/local-mcp-bridge/README.md) | Outbound WS client connecting local stdio MCP servers to `mcp-gateway` | Connects to `ws://localhost:8768` |
| [apps/interface-cli](./apps/interface-cli/README.md) | Published CLI (`@ducy23061999/browcall-cli` / `browcall`) supervising backend services and ngrok | — |
| [apps/desktop-app](./apps/desktop-app/README.md) | Electron + React control center managing services & bridges via `interface-cli` with macOS/Linux auto-start and tray | — |
| [packages/interfaces](./packages/interfaces/README.md) | Shared enums/types (`CommuteEvent`, `ConnectWindowEnum`, `TabSession`, `WSPayload`) | — |
| [packages/n8n-nodes-browcall-gate](./packages/n8n-nodes-browcall-gate/README.md) | Custom n8n node calling `gpt-auto-api` | — |
| [scripts/](./scripts) | [prepare-cli-dist.js](./scripts/prepare-cli-dist.js), [n8n-nodes-browcall-gate.sh](./scripts/n8n-nodes-browcall-gate.sh), [test-mcp-e2e.ts](./scripts/test-mcp-e2e.ts), [test-multi-bridge-e2e.ts](./scripts/test-multi-bridge-e2e.ts) | — |

---

## Common Commands

```bash
# Development servers
yarn serve                     # Start gpt-auto-api (HTTP :8766, WS :8765)
yarn serve:gateway             # Start mcp-gateway (HTTP :8767, WS :8768)
yarn serve:bridge              # Start local-mcp-bridge
yarn serve:desktop             # Start Electron desktop-app

# Build
yarn build                     # Build gpt-auto-api
yarn build:gateway             # Build mcp-gateway
yarn build:bridge              # Build local-mcp-bridge
yarn build:cli                 # Build interface-cli
yarn build:desktop             # Build Electron desktop-app (renderer + main + preload)
yarn build:all:apps            # Build backend apps + interface-cli
yarn build-extension-react     # Build Chrome extension (app + background + inject -> dist/apps/extension)
yarn watch-extension-build     # Rebuild extension on changes in apps/extension/src

# CLI & Desktop packaging
yarn prepare:cli-dist          # Bundle backend dists, mcp-config.sample.json, README, and docs/ into dist/apps/interface-cli
npm run package:desktop:mac     # Build standalone resources & package macOS (.dmg, .zip) into dist/installers/desktop-app
npm run package:desktop:linux   # Build standalone resources & package Linux (.AppImage, .deb) into dist/installers/desktop-app

# Lint, Typecheck & Verification
yarn lint                      # nx lint gpt-auto-api
yarn test                      # nx test gpt-auto-api
npx tsc -p apps/extension/tsconfig.app.json --noEmit
npx ts-node scripts/test-mcp-e2e.ts
npx ts-node scripts/test-multi-bridge-e2e.ts
```

---

## Architectural Invariants & Conventions

1. **Extension MV3 Session Persistence ([apps/extension](./apps/extension/README.md))**:
   - Service workers terminate when idle. Persist active `TabSession` records in `chrome.storage.session` (`active-session:<tabId>`) alongside the in-memory `activeSession` map in [background.ts](./apps/extension/src/background.ts).
   - `GET_SESSION` handlers must return `true` when responding asynchronously from `chrome.storage.session`.
   - Supported hosts ([manifest.json](./apps/extension/manifest.json) & `Host` enum) are `chatgpt.com`, `claude.ai`, `gemini.google.com`, and `perplexity.ai`. Keep host lists synchronized across [manifest.json](./apps/extension/manifest.json), [interface.ts](./apps/extension/src/common/interface.ts), [UnsupportedPage.tsx](./apps/extension/src/app-ui/components/UnsupportedPage.tsx), and docs.

2. **GPT Auto API WebSocket Queueing & Correlation ([apps/gpt-auto-api](./apps/gpt-auto-api/README.md))**:
   - `WebSocketServer` ([websocket.ts](./apps/gpt-auto-api/src/services/websocket.ts)) maintains per-connection `ConnectionState` (never share pending requests/queues across connections). Each browser tab handles one in-flight request at a time; concurrent requests queue per connection.
   - Strictly correlate WS `answer`/`stop` frames by `uuid`.
   - Valid `outputFormat` values are `json`, `plain`, `markdown` (default: `markdown`).
   - `/v1/messages` ([messages.v1.ts](./apps/gpt-auto-api/src/routes/api/messages.v1.ts)) caches `initialContext` per `ConnectionState` (`contextInitialized`), fast-paths `output_config.format.type === 'json_schema'`, and logs CSV telemetry under `logs/`.

3. **Workspace-Aware MCP Routing ([apps/mcp-gateway](./apps/mcp-gateway/README.md) & [apps/local-mcp-bridge](./apps/local-mcp-bridge/README.md))**:
   - Multiple bridges—including duplicate `bridgeId`s—can connect concurrently via unique `connectionId`s ([bridge-manager.ts](./apps/mcp-gateway/src/services/bridge-manager.ts)).
   - Explicit `workspaceId` (`?workspaceId=` or `x-workspace-id`) must route strictly to matching bridges and never silently fall back to another workspace.
   - Colliding tool names across bridges are disambiguated as `<workspaceId>__<tool>` (or `<bridgeId>__<tool>` / `<connectionId>__<tool>`) and stripped on `tools/call`.

4. **CLI Bundle Sync ([apps/interface-cli](./apps/interface-cli/README.md))**:
   - [prepare-cli-dist.js](./scripts/prepare-cli-dist.js) copies `dist/apps/{gpt-auto-api,mcp-gateway,local-mcp-bridge}`, [mcp-config.sample.json](./mcp-config.sample.json), [apps/interface-cli/README.md](./apps/interface-cli/README.md), and `docs/` into `dist/apps/interface-cli`. Re-run `yarn build:all:apps && yarn prepare:cli-dist` after updating backend apps or `docs/` if preparing a CLI release.

5. **Workspace-Aware Tool Execution**:
   - When executing MCP filesystem/command tools across multiple local bridges, always resolve `User Request -> Workspace Resolution -> Bridge Resolution -> Tool Execution`. Never access paths outside the target bridge's allowed scope.

6. **Desktop App Packaging & Dev Runner ([apps/desktop-app](./apps/desktop-app/README.md))**:
   - [dev-runner.js](./apps/desktop-app/scripts/dev-runner.js) strips `ELECTRON_RUN_AS_NODE` before spawning Electron and serves the renderer on `http://127.0.0.1:4310` with `BROWCALL_DEV=1`.
   - [prepare-desktop-resources.js](./apps/desktop-app/scripts/prepare-desktop-resources.js) compiles `gpt-auto-api`, `mcp-gateway`, `local-mcp-bridge`, and `interface-cli` into self-contained single-file CommonJS bundles under `dist/apps/desktop-app-resources/interface-cli` so packaged `.app` / `.AppImage` / `.deb` builds work without external `node_modules`.
   - Runtime configuration and unified service logs are persisted under `~/.browcall/desktop-config.json` and `~/.browcall/logs/`.
