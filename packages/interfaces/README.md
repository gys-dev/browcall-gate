# `@lib/interfaces` (`packages/interfaces`)

Shared TypeScript event enums and payload interfaces used across `apps/extension` and `apps/gpt-auto-api`.

## Exports (`src/index.ts`)

- **`CommuteEvent`** (`src/events/commute-event.ts`): WebSocket handshake & chat events (`register`, `register_response`, `chat`, `chat_response`).
- **`ConnectWindowEnum`** (`src/events/window-events.ts`): Chrome extension popup ↔ background ↔ content-script messages (`SET_PORTS`, `DISCONNECT`, `DISCONNECTED`, `NEW_SESSION`, `GET_SESSION`, `GET_TAB_ID`, `POLLING_SESSION`, `OCCUPIED`, `AVAILABLE`).
- **`TabSession`** (`src/events/window-events.ts`): `{ tabId: number; apiPort: number; socketPort: number }`.
- **`WSPayload<T>`** (`src/events/socket-event.ts`): `{ type: string; data?: T }`.

## Building & Testing

```bash
nx build interfaces
nx test interfaces
```
