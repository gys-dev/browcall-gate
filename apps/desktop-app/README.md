# Browcall Desktop (`apps/desktop-app`)

Electron + React + Tailwind control center for managing Browcall services and workspace MCP bridges on **macOS** and **Linux**.

## Features
- **Service Management via `interface-cli`**: Start, stop, restart, configure ports/ngrok, and stream logs for `gpt-auto-api` (`:8766` / `:8765`) and `mcp-gateway` (`:8767` / `:8768`). If no override, bundled, workspace, or global CLI is found, Browcall Desktop automatically resolves it by installing `@ducy23061999/browcall-cli` via `npm` into `~/.browcall/runtime/npm-cli` (also triggerable manually from **Settings & Boot**).
- **Local MCP Bridge List**: Add, edit (`mcp-config.json`), generate from template via `interface-cli`, and run multiple `local-mcp-bridge` instances concurrently against `mcp-gateway`.
- **Connections & Tools Inspector**: View pinned Chrome Extension WebSocket tabs (`gpt-auto-api` `/health` & `/connections`), connected gateway bridges (`/bridges`), and searchable aggregated tools with input schemas.
- **Background Tray & Boot Auto-Start**:
  - **System Tray**: Closing the window hides to tray so services keep running in the background.
  - **macOS (`launchd`)**: Generates and loads `~/Library/LaunchAgents/com.browcall.*.plist` units invoking `interface-cli` on login/boot.
  - **Linux (`systemd --user` / XDG autostart)**: Generates and enables `~/.config/systemd/user/browcall-*.service` units (with `~/.config/autostart/*.desktop` fallback and AppImage runtime mirroring to `~/.browcall/runtime/interface-cli`).
- **Persistence**: Configuration is stored in `~/.browcall/desktop-config.json` and logs in `~/.browcall/logs/`.

## Development

```bash
# Build backend services and interface-cli first (optional if using bundled/global CLI)
npm run build:all:apps

# Run Electron desktop app in dev mode (builds main/preload, starts Vite on 127.0.0.1:4310, opens Electron + DevTools)
npm run serve:desktop

# Production build (renderer + main + preload)
npm run build:desktop
```

> **Note:** Always use the Electron window opened by `npm run serve:desktop`. Opening `http://127.0.0.1:4310` directly in a standard browser lacks the Electron `preload.js` IPC bridge (`window.browcall`).

## Direct Desktop Installers (macOS & Linux)

Package standalone installable bundles (`.dmg` / `.zip` for macOS, `.AppImage` / `.deb` for Linux) with self-contained single-file `interface-cli` and backend runtime bundles under `dist/installers/desktop-app/`:

```bash
# macOS (.dmg & .zip)
npm run package:desktop:mac

# Linux (.AppImage & .deb)
npm run package:desktop:linux
```
