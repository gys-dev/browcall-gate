import WebSocket, { WebSocketServer as WSServer } from 'ws';
import { randomUUID } from 'crypto';
import { CommuteEvent, WSPayload } from 'interfaces';
import {
  buildTranscriptCompact,
  ConversationTurn,
  truncateText,
} from './context-compactor';
import { buildActiveProjectContext } from './project-context';

interface WSRequest {
  uuid: string;
  text: string;
  initialContext?: {
    system: string;
    initialUser: string;
  };
  outputFormat: string;
}

interface WSChatResponse {
  text: string;
  uuid: string;
}

type MessageType = 'answer' | 'stop' | 'register';

type WSCallback = (type: MessageType, response: string, uuid?: string) => void;

const REQUEST_TIMEOUT_MS = 300_000;
const NEXT_DISPATCH_DELAY_MS = 300;
const HANDOFF_TTL_MS = 60_000;
const MAX_STORED_TURNS = 80;
const MAX_STORED_TURN_CHARS = 12_000;
const DEFAULT_COMPACT_TARGET_CHARS = 2_500;
const DEFAULT_STREAM_CHUNK_THRESHOLD = 8_192;
const DEFAULT_STREAM_CHUNK_SIZE = 4_096;

interface PendingRequest {
  targetUuid: string;
  request: WSPayload<WSRequest>;
  callback: WSCallback;
  listener: (message: WebSocket.RawData) => void;
  timeoutHandle: NodeJS.Timeout;
}

// A request that arrived while its target connection was already busy with
// another request. It waits here until the connection frees up.
interface QueuedRequest {
  request: WSPayload<WSRequest>;
  targetUuid: string;
  callback: WSCallback;
}

/**
 * Per-browser-connection state. Each connection owns its own pending
 * requests, response buffer, and queue — nothing is shared across
 * connections. Only ONE request is ever actually in flight (socket.send)
 * on a given connection at a time; the browser side can't multiplex.
 */
interface RegisterPayload {
  tabId?: number;
  host?: string;
  url?: string;
  title?: string;
  switchId?: string;
  customInitialPrompt?: string;
}

export interface TabTargetFilter {
  tabId?: number;
  connectionId?: string;
  host?: string;
}

interface ConnectionState {
  id: string;
  socket: WebSocket;
  tabId?: number;
  host?: string;
  url?: string;
  title?: string;
  connectedAt: string;
  contextInitialized: boolean;
  customInitialPrompt?: string;
  lastSystemPrompt?: string;
  turns: ConversationTurn[];
  rotationCount: number;
  lastRotatedAt?: string;
  handedOff?: boolean;
  isDispatching?: boolean;
  finalTextMap: Map<string, string>;
  pendingRequests: Map<string, PendingRequest>;
  queue: QueuedRequest[];
}

interface PendingHandoff {
  switchId: string;
  expiresTimer: NodeJS.Timeout;
  pendingRequests: Array<{
    targetUuid: string;
    request: WSPayload<WSRequest>;
    callback: WSCallback;
  }>;
  queue: QueuedRequest[];
  lastSystemPrompt?: string;
  customInitialPrompt?: string;
  turns: ConversationTurn[];
  rotationCount: number;
  contextInitialized: boolean;
}

export interface WebSocketServerOptions {
  port?: number;
  compactTargetChars?: number;
  projectContextProvider?: () => Promise<string>;
  streamChunkThreshold?: number;
  streamChunkSize?: number;
}

export class WebSocketServer {
  private server: WSServer;
  private connections = new Map<string, ConnectionState>();
  private pendingHandoffs = new Map<string, PendingHandoff>();
  private cancelledUuids = new Set<string>();
  private readonly compactTargetChars: number;
  private readonly projectContextProvider: () => Promise<string>;
  private readonly streamChunkThreshold: number;
  private readonly streamChunkSize: number;

  constructor(options: WebSocketServerOptions = {}) {
    const port =
      options.port !== undefined
        ? options.port
        : process.env.WS_PORT
          ? Number(process.env.WS_PORT)
          : 8765;
    this.compactTargetChars = options.compactTargetChars ?? DEFAULT_COMPACT_TARGET_CHARS;
    this.projectContextProvider =
      options.projectContextProvider ??
      (process.env.JEST_WORKER_ID ? async () => '' : () => buildActiveProjectContext());
    this.streamChunkThreshold = options.streamChunkThreshold ?? DEFAULT_STREAM_CHUNK_THRESHOLD;
    this.streamChunkSize = Math.max(512, options.streamChunkSize ?? DEFAULT_STREAM_CHUNK_SIZE);
    this.server = new WSServer({ port });
    this.initialize();
  }

  private initialize(): void {
    this.server.on('connection', (socket: WebSocket) => {
      const connectionId = randomUUID();
      const state: ConnectionState = {
        id: connectionId,
        socket,
        connectedAt: new Date().toISOString(),
        contextInitialized: false,
        turns: [],
        rotationCount: 0,
        finalTextMap: new Map(),
        pendingRequests: new Map(),
        queue: [],
      };
      this.connections.set(connectionId, state);

      console.log(`Browser connected (id: ${connectionId}), total connections: ${this.connections.size}`);

      this.listenCommuteEvent(state);

      console.log(`WebSocket server is running at ws://localhost:${this.getListeningPort()}`);
    });
  }

  private sendControlAck(
    socket: WebSocket,
    type: CommuteEvent,
    requestId: string | undefined,
    payload: Record<string, unknown>
  ) {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(
      JSON.stringify({
        type,
        data: {
          ...payload,
          requestId,
        },
      })
    );
  }

  private appendTurn(state: ConnectionState, role: 'user' | 'assistant', rawText: string) {
    const text = truncateText(rawText, MAX_STORED_TURN_CHARS);
    if (!text) return;

    const turn: ConversationTurn = {
      role,
      text,
      timestamp: Date.now(),
    };
    state.turns.push(turn);
    if (state.turns.length > MAX_STORED_TURNS) {
      state.turns.splice(0, state.turns.length - MAX_STORED_TURNS);
    }
  }

  private applyHandoffToState(state: ConnectionState, handoff: PendingHandoff) {
    clearTimeout(handoff.expiresTimer);
    state.lastSystemPrompt = handoff.lastSystemPrompt;
    if (handoff.customInitialPrompt !== undefined) {
      state.customInitialPrompt = handoff.customInitialPrompt;
    }
    state.turns = handoff.turns;
    state.rotationCount = handoff.rotationCount;
    state.contextInitialized = handoff.contextInitialized;

    const parkedAsQueued: QueuedRequest[] = handoff.pendingRequests.map((p) => ({
      request: p.request,
      targetUuid: p.targetUuid,
      callback: p.callback,
    }));
    state.queue.push(...parkedAsQueued, ...handoff.queue);
  }

  private scheduleQueuedDispatch(state: ConnectionState) {
    if (state.isDispatching || state.pendingRequests.size > 0 || state.queue.length === 0) return;
    setTimeout(() => {
      if (state.isDispatching || state.pendingRequests.size > 0) return;
      const next = state.queue.shift();
      if (!next) return;

      if (state.socket.readyState === WebSocket.OPEN) {
        void this.dispatch(state, next.request, next.targetUuid, next.callback);
      } else {
        next.callback('stop', 'api error: browser not connected', next.targetUuid);
      }
    }, NEXT_DISPATCH_DELAY_MS);
  }

  private listenCommuteEvent(state: ConnectionState) {
    const { socket, id } = state;

    socket.on('close', () => {
      console.log(`Browser connection disconnected (id: ${id})`);
      this.cleanupConnection(state, 'Browser connection disconnected');
      this.connections.delete(id);
    });

    socket.on('message', (message) => {
      try {
        const jsonObject = JSON.parse(
          message.toString('utf8')
        ) as WSPayload<any>;

        switch (jsonObject.type) {
          case CommuteEvent.Register: {
            console.log('request register', jsonObject);
            const rawData = jsonObject.data as unknown;
            let switchId: string | undefined;
            if (typeof rawData === 'number') {
              state.tabId = rawData;
            } else if (rawData && typeof rawData === 'object') {
              const info = rawData as RegisterPayload;
              if (typeof info.tabId === 'number') state.tabId = info.tabId;
              if (typeof info.host === 'string') state.host = info.host;
              if (typeof info.url === 'string') state.url = info.url;
              if (typeof info.title === 'string') state.title = info.title;
              if (typeof info.switchId === 'string' && info.switchId) switchId = info.switchId;
              if (typeof info.customInitialPrompt === 'string') {
                state.customInitialPrompt = info.customInitialPrompt;
              }
            }
            if (typeof state.tabId === 'number' && !switchId) {
              for (const [otherId, otherState] of Array.from(this.connections.entries())) {
                if (otherId !== state.id && otherState.tabId === state.tabId && !otherState.handedOff) {
                  this.cleanupConnection(otherState, 'Superseded by re-registered tab connection');
                  this.connections.delete(otherId);
                  try {
                    otherState.socket.terminate();
                  } catch {
                    // ignore socket termination errors
                  }
                }
              }
            }
            if (switchId && this.pendingHandoffs.has(switchId)) {
              const handoff = this.pendingHandoffs.get(switchId)!;
              this.pendingHandoffs.delete(switchId);
              this.applyHandoffToState(state, handoff);
            }
            socket.send(JSON.stringify({ type: CommuteEvent.RegisterResponse }));
            break;
          }

          case CommuteEvent.ContextCompactRequest: {
            this.handleContextCompactRequest(state, jsonObject.data);
            break;
          }

          case CommuteEvent.ContextReset: {
            this.handleContextReset(state, jsonObject.data);
            break;
          }

          case CommuteEvent.TabSwitchPrepare: {
            this.handleTabSwitchPrepare(state, jsonObject.data);
            break;
          }

          default:
        }
      } catch (e) {
        console.error('Error parsing WS commute message:', e);
      }
    });
  }

  private handleContextCompactRequest(
    state: ConnectionState,
    data: {
      requestId?: string;
      domTurns?: ConversationTurn[];
      targetChars?: number;
    } = {}
  ) {
    const requestId = data?.requestId;
    const targetChars = data?.targetChars || this.compactTargetChars;
    const domTurns = Array.isArray(data?.domTurns) ? data.domTurns : [];
    const compactSummary = buildTranscriptCompact(state.turns, domTurns, { targetChars });

    this.sendControlAck(state.socket, CommuteEvent.ContextCompactResponse, requestId, {
      ok: true,
      compactSummary,
      systemPrompt: state.lastSystemPrompt,
      source: 'transcript',
    });
  }

  private handleContextReset(
    state: ConnectionState,
    data: {
      requestId?: string;
      compactSummary?: string;
      contextReloaded?: boolean;
      clearQueue?: boolean;
      url?: string;
      title?: string;
      switchId?: string;
    } = {}
  ) {
    const requestId = data?.requestId;

    if (data?.switchId && this.pendingHandoffs.has(data.switchId)) {
      const handoff = this.pendingHandoffs.get(data.switchId)!;
      this.pendingHandoffs.delete(data.switchId);
      this.applyHandoffToState(state, handoff);
    }

    state.finalTextMap.clear();
    if (data?.clearQueue) {
      for (const queued of state.queue) {
        queued.callback('stop', 'api error: queue cleared on context reset', queued.targetUuid);
      }
      state.queue = [];
    }

    const compactSummary = (data?.compactSummary || '').trim();
    state.turns = compactSummary
      ? [{ role: 'system', text: compactSummary, timestamp: Date.now() }]
      : [];
    state.contextInitialized = Boolean(data?.contextReloaded);
    state.rotationCount += 1;
    state.lastRotatedAt = new Date().toISOString();
    if (typeof data?.url === 'string') state.url = data.url;
    if (typeof data?.title === 'string') state.title = data.title;

    this.sendControlAck(state.socket, CommuteEvent.ContextResetResponse, requestId, {
      ok: true,
      contextInitialized: state.contextInitialized,
      rotationCount: state.rotationCount,
      lastRotatedAt: state.lastRotatedAt,
    });

    this.scheduleQueuedDispatch(state);
  }

  private handleTabSwitchPrepare(
    state: ConnectionState,
    data: {
      requestId?: string;
      switchId?: string;
    } = {}
  ) {
    const requestId = data?.requestId;
    const switchId = data?.switchId || randomUUID();

    const parkedPending: PendingHandoff['pendingRequests'] = [];
    for (const [uuid, pending] of Array.from(state.pendingRequests.entries())) {
      clearTimeout(pending.timeoutHandle);
      state.socket.off('message', pending.listener);
      state.pendingRequests.delete(uuid);
      state.finalTextMap.delete(uuid);
      parkedPending.push({
        targetUuid: uuid,
        request: pending.request,
        callback: pending.callback,
      });
    }

    const parkedQueue = [...state.queue];
    state.queue = [];
    state.handedOff = true;

    const expiresTimer = setTimeout(() => {
      const expired = this.pendingHandoffs.get(switchId);
      if (!expired) return;
      this.pendingHandoffs.delete(switchId);
      for (const p of expired.pendingRequests) {
        p.callback('stop', 'api error: new tab handoff timed out', p.targetUuid);
      }
      for (const q of expired.queue) {
        q.callback('stop', 'api error: new tab handoff timed out', q.targetUuid);
      }
    }, HANDOFF_TTL_MS);

    this.pendingHandoffs.set(switchId, {
      switchId,
      expiresTimer,
      pendingRequests: parkedPending,
      queue: parkedQueue,
      lastSystemPrompt: state.lastSystemPrompt,
      customInitialPrompt: state.customInitialPrompt,
      turns: [...state.turns],
      rotationCount: state.rotationCount,
      contextInitialized: state.contextInitialized,
    });

    this.sendControlAck(state.socket, CommuteEvent.TabSwitchPrepareResponse, requestId, {
      ok: true,
      switchId,
      parkedCount: parkedPending.length + parkedQueue.length,
    });
  }

  /**
   * Cancels every in-flight and queued request belonging to a single
   * connection (used when that connection's socket closes).
   */
  private cleanupConnection(state: ConnectionState, reason: string) {
    if (state.handedOff) {
      for (const pending of Array.from(state.pendingRequests.values())) {
        clearTimeout(pending.timeoutHandle);
        state.socket.off('message', pending.listener);
      }
      state.pendingRequests.clear();
      state.finalTextMap.clear();
      state.queue = [];
      return;
    }

    for (const [uuid, pending] of Array.from(state.pendingRequests.entries())) {
      clearTimeout(pending.timeoutHandle);
      state.socket.off('message', pending.listener);
      state.pendingRequests.delete(uuid);
      state.finalTextMap.delete(uuid);
      pending.callback('stop', reason, uuid);
    }

    // Requests that never even got dispatched because the connection died
    // while they were waiting in line
    for (const queued of state.queue) {
      queued.callback('stop', reason, queued.targetUuid);
    }
    state.queue = [];
  }

  // Centralized cleanup for a single finished/timed-out request. Once the
  // connection is free again, dispatch whatever is next in its queue
  // (if anything) — after a short delay so the browser has time to settle
  // before we send it the next request.
  private finishRequest(state: ConnectionState, targetUuid: string) {
    const pending = state.pendingRequests.get(targetUuid);
    if (!pending) return;

    clearTimeout(pending.timeoutHandle);
    state.socket.off('message', pending.listener);
    state.pendingRequests.delete(targetUuid);
    state.finalTextMap.delete(targetUuid);

    if (state.queue.length === 0) return;

    this.scheduleQueuedDispatch(state);
  }

  private armRequestTimeout(
    state: ConnectionState,
    targetUuid: string,
    callback: WSCallback
  ): NodeJS.Timeout {
    return setTimeout(() => {
      console.warn(`Request timed out (connection: ${state.id}), uuid:`, targetUuid);
      const text = state.finalTextMap.get(targetUuid) || '';
      this.finishRequest(state, targetUuid);
      callback('stop', text || 'timeout waiting for browser response', targetUuid);
    }, REQUEST_TIMEOUT_MS);
  }

  private listenMessageCallBack = (
    state: ConnectionState,
    targetUuid: string,
    message: WebSocket.RawData,
    callback: WSCallback
  ) => {
    try {
      const jsonObject = JSON.parse(
        message.toString('utf8')
      ) as WSPayload<WSChatResponse>;

      const msgUuid = jsonObject.data?.uuid;

      // Strictly require a matching uuid. A message with no uuid (or a
      // mismatched one) is never assumed to belong to this request —
      // previously a missing uuid was let through, which let stray/late
      // messages from a just-finished request on this same connection
      // bleed into the next one's buffer.
      if (msgUuid !== targetUuid) {
        return;
      }

      if (jsonObject.type === 'stop') {
        const text = state.finalTextMap.get(targetUuid) || jsonObject.data?.text || '';
        this.finishRequest(state, targetUuid);
        this.appendTurn(state, 'assistant', text);
        callback('stop', text, targetUuid);
      } else if (jsonObject.type === 'answer') {
        const text = jsonObject?.data?.text || '';
        state.finalTextMap.set(targetUuid, text);
        // Reset inactivity timeout whenever streaming progress arrives
        const pending = state.pendingRequests.get(targetUuid);
        if (pending) {
          clearTimeout(pending.timeoutHandle);
          pending.timeoutHandle = this.armRequestTimeout(state, targetUuid, callback);
        }
        callback('answer', text, targetUuid);
      }
    } catch (e) {
      console.error('Error parsing WS message:', e);
    }
  };


  /**
   * Actually sends the request over the wire and starts tracking it.
   * Only ever called when the connection has no other request in flight.
   */
  private async dispatch(
    state: ConnectionState,
    request: WSPayload<WSRequest>,
    targetUuid: string,
    callback: WSCallback
  ): Promise<void> {
    state.isDispatching = true;
    try {
      console.log(`Sending request to browser (connection: ${state.id}):`, request.type, 'uuid:', targetUuid);

      const { initialContext, ...requestData } = request.data;
      if (initialContext?.system) {
        state.lastSystemPrompt = initialContext.system;
      }

      let projectContext = '';
      if (!state.contextInitialized) {
        try {
          projectContext = (await this.projectContextProvider()).trim();
        } catch {
          projectContext = '';
        }
      }

      if (this.cancelledUuids.delete(targetUuid)) {
        return;
      }

      if (state.socket.readyState !== WebSocket.OPEN) {
        callback('stop', 'api error: browser not connected', targetUuid);
        return;
      }

      let outgoingText = request.data.text;
      if (!state.contextInitialized) {
        const customPrompt = (state.customInitialPrompt || '').trim();
        const systemText = (initialContext?.system || '').trim();
        const initialUser = (initialContext?.initialUser || '').trim();
        const currentText = (request.data.text || '').trim();

        const parts = [
          projectContext,
          customPrompt,
          systemText,
          initialUser && initialUser !== currentText ? initialUser : '',
          request.data.text,
        ].filter((part) => Boolean(part && part.trim()));

        if (parts.length > 0) {
          outgoingText = parts.join('\n\n');
        }
      }

      const outgoingRequest: WSPayload<WSRequest> = {
        ...request,
        data: {
          ...requestData,
          text: outgoingText,
        },
      };

      const userTurnText = initialContext
        ? request.data.text || initialContext.initialUser
        : request.data.text;
      this.appendTurn(state, 'user', userTurnText);

      const listener = (message: WebSocket.RawData) => {
        this.listenMessageCallBack(state, targetUuid, message, callback);
      };

      const timeoutHandle = this.armRequestTimeout(state, targetUuid, callback);

      state.pendingRequests.set(targetUuid, {
        targetUuid,
        request,
        callback,
        listener,
        timeoutHandle,
      });

      state.socket.on('message', listener);
      await this.sendOutgoingChatPayload(state, outgoingRequest, targetUuid);
      state.contextInitialized = true;
    } finally {
      state.isDispatching = false;
      this.scheduleQueuedDispatch(state);
    }
  }

  private async sendOutgoingChatPayload(
    state: ConnectionState,
    outgoingRequest: WSPayload<WSRequest>,
    targetUuid: string
  ): Promise<void> {
    const text = outgoingRequest.data?.text || '';
    if (text.length <= this.streamChunkThreshold) {
      if (state.socket.readyState === WebSocket.OPEN) {
        state.socket.send(JSON.stringify(outgoingRequest));
      }
      return;
    }

    const totalChunks = Math.ceil(text.length / this.streamChunkSize);
    const { text: _omittedText, ...metaFields } = outgoingRequest.data;

    if (state.socket.readyState !== WebSocket.OPEN) return;
    state.socket.send(
      JSON.stringify({
        type: CommuteEvent.ChatStreamStart,
        data: {
          ...metaFields,
          uuid: targetUuid,
          totalLength: text.length,
          totalChunks,
        },
      })
    );

    for (let index = 0; index < totalChunks; index++) {
      if (
        this.cancelledUuids.has(targetUuid) ||
        !state.pendingRequests.has(targetUuid) ||
        state.socket.readyState !== WebSocket.OPEN
      ) {
        return;
      }

      const start = index * this.streamChunkSize;
      const chunk = text.slice(start, start + this.streamChunkSize);
      state.socket.send(
        JSON.stringify({
          type: CommuteEvent.ChatStreamChunk,
          data: {
            uuid: targetUuid,
            index,
            totalChunks,
            chunk,
          },
        })
      );

      // Yield briefly every 4 chunks so Node's event loop stays responsive on huge payloads
      if ((index + 1) % 4 === 0 && index + 1 < totalChunks) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }

    if (
      !this.cancelledUuids.has(targetUuid) &&
      state.pendingRequests.has(targetUuid) &&
      state.socket.readyState === WebSocket.OPEN
    ) {
      state.socket.send(
        JSON.stringify({
          type: CommuteEvent.ChatStreamEnd,
          data: {
            uuid: targetUuid,
            totalChunks,
            totalLength: text.length,
          },
        })
      );
    }
  }

  /**
   * Picks a connection to use: prefers a fully idle one (nothing in flight).
   */
  private pickBestConnection(): ConnectionState | null {
    let idle: ConnectionState | null = null;
    let leastBusy: ConnectionState | null = null;

    for (const state of this.connections.values()) {
      if (state.socket.readyState !== WebSocket.OPEN) continue;

      if (!state.isDispatching && state.pendingRequests.size === 0) {
        if (!idle) idle = state;
        continue;
      }

      const load = state.pendingRequests.size + state.queue.length + (state.isDispatching ? 1 : 0);
      const leastBusyLoad = leastBusy
        ? leastBusy.pendingRequests.size + leastBusy.queue.length + (leastBusy.isDispatching ? 1 : 0)
        : Infinity;
      if (load < leastBusyLoad) {
        leastBusy = state;
      }
    }

    return idle || leastBusy;
  }

  public sendRequest(request: WSPayload<WSRequest>, callback: WSCallback): void {
    const targetUuid = request.data?.uuid || '';

    if (!targetUuid) {
      callback('stop', 'api error: missing uuid', targetUuid);
      return;
    }

    const state = this.pickBestConnection();
    if (!state) {
      callback('stop', 'api error: no browser connected', targetUuid);
      return;
    }

    const alreadyTracked =
      state.pendingRequests.has(targetUuid) ||
      state.queue.some((q) => q.targetUuid === targetUuid);
    if (alreadyTracked) {
      callback('stop', 'api error: duplicate uuid already in flight', targetUuid);
      return;
    }

    if (!state.isDispatching && state.pendingRequests.size === 0) {
      // Connection is free — send immediately
      void this.dispatch(state, request, targetUuid, callback);
    } else {
      // Connection is busy with another request — wait our turn so the two
      // never overlap on the same socket
      console.log(`Connection ${state.id} busy, queuing request uuid: ${targetUuid}`);
      state.queue.push({ request, targetUuid, callback });
    }
  }

  public getListeningPort(): number {
    const addr = this.server.address();
    if (typeof addr === 'object' && addr && 'port' in addr) {
      return addr.port;
    }
    return process.env.WS_PORT ? Number(process.env.WS_PORT) : 8765;
  }

  public getConnectionsSummary() {
    return Array.from(this.connections.values()).map((state) => ({
      id: state.id,
      tabId: state.tabId,
      host: state.host,
      url: state.url,
      title: state.title,
      connectedAt: state.connectedAt,
      readyState: state.socket.readyState,
      contextInitialized: state.contextInitialized,
      inFlightCount: state.pendingRequests.size,
      queuedCount: state.queue.length,
      turnCount: state.turns.length,
      rotationCount: state.rotationCount,
      lastRotatedAt: state.lastRotatedAt,
    }));
  }

  public getConnectedTabs() {
    return Array.from(this.connections.values())
      .filter((state) => state.socket.readyState === WebSocket.OPEN)
      .map((state) => ({
        connectionId: state.id,
        tabId: state.tabId,
        host: state.host,
        url: state.url,
        title: state.title,
        connectedAt: state.connectedAt,
        inFlightCount: state.pendingRequests.size,
        queuedCount: state.queue.length,
      }));
  }

  public close(): Promise<void> {
    for (const handoff of this.pendingHandoffs.values()) {
      clearTimeout(handoff.expiresTimer);
    }
    this.pendingHandoffs.clear();
    for (const state of this.connections.values()) {
      this.cleanupConnection(state, 'WebSocket server shutting down');
      state.socket.terminate();
    }
    this.connections.clear();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private findConnection(target: TabTargetFilter = {}): ConnectionState {
    const open = Array.from(this.connections.values()).filter(
      (s) => s.socket.readyState === WebSocket.OPEN
    );

    if (open.length === 0) {
      throw new Error('No browser tabs are currently connected to gpt-auto-api');
    }

    if (target.connectionId) {
      const match = open.find((s) => s.id === target.connectionId);
      if (!match) {
        throw new Error(`No connected tab found for connectionId "${target.connectionId}"`);
      }
      return match;
    }

    if (typeof target.tabId === 'number') {
      const match = open.find((s) => s.tabId === target.tabId);
      if (!match) {
        throw new Error(`No connected tab found for tabId ${target.tabId}`);
      }
      return match;
    }

    if (target.host) {
      const exact = open.filter((s) => s.host === target.host);
      if (exact.length === 1) return exact[0];
      if (exact.length > 1) {
        throw new Error(
          `Multiple tabs connected for host "${target.host}". Specify tabId or connectionId (${exact
            .map((s) => `tabId=${s.tabId ?? 'unknown'}`)
            .join(', ')}).`
        );
      }

      const fuzzy = open.filter((s) => s.host?.includes(target.host!));
      if (fuzzy.length === 1) return fuzzy[0];
      if (fuzzy.length > 1) {
        throw new Error(
          `Multiple tabs match host "${target.host}". Specify tabId or connectionId.`
        );
      }
      throw new Error(`No connected tab found for host "${target.host}"`);
    }

    if (open.length === 1) {
      return open[0];
    }

    throw new Error(
      `Multiple browser tabs are connected (${open
        .map((s) => `${s.host || 'unknown'}:tabId=${s.tabId ?? s.id}`)
        .join(', ')}). Specify tabId, host, or connectionId.`
    );
  }

  /**
   * Sends a non-blocking control RPC (e.g. DOM inspection or selector update)
   * correlated by requestId, bypassing the chat taskQueue.
   */
  public sendControlRequest<T = any>(
    target: TabTargetFilter,
    requestType: CommuteEvent,
    responseType: CommuteEvent,
    payload: Record<string, unknown> = {},
    timeoutMs = 10000
  ): Promise<T> {
    const state = this.findConnection(target);
    const requestId = randomUUID();

    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        state.socket.off('message', listener);
        state.socket.off('close', onClose);
      };

      const onClose = () => {
        cleanup();
        reject(new Error('Browser tab disconnected before responding'));
      };

      const listener = (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString('utf8')) as WSPayload<any>;
          if (msg.type === responseType && msg.data?.requestId === requestId) {
            cleanup();
            if (msg.data?.ok === false) {
              reject(new Error(msg.data.error || 'Browser control request failed'));
            } else {
              resolve(msg.data as T);
            }
          }
        } catch {
          // ignore unrelated frames
        }
      };

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${responseType} from browser tab`));
      }, timeoutMs);

      state.socket.on('message', listener);
      state.socket.once('close', onClose);
      state.socket.send(
        JSON.stringify({
          type: requestType,
          data: {
            ...payload,
            requestId,
          },
        })
      );
    });
  }

  /**
   * Cancels a specific request by uuid, whether it's currently in flight
   * or still waiting in a connection's queue.
   */
  public cancelRequest(targetUuid: string): void {
    this.cancelledUuids.add(targetUuid);
    const cleanupCancelTimer = setTimeout(() => {
      this.cancelledUuids.delete(targetUuid);
    }, 60_000);
    cleanupCancelTimer.unref?.();

    for (const state of this.connections.values()) {
      if (state.pendingRequests.has(targetUuid)) {
        this.finishRequest(state, targetUuid);
        if (state.socket.readyState === WebSocket.OPEN) {
          state.socket.send(
            JSON.stringify({
              type: CommuteEvent.CancelChat,
              data: { uuid: targetUuid },
            })
          );
        }
        return;
      }

      const queueIndex = state.queue.findIndex((q) => q.targetUuid === targetUuid);
      if (queueIndex !== -1) {
        state.queue.splice(queueIndex, 1);
        return;
      }
    }
  }
}

let instance: WebSocketServer | null = null;
export const getWebsocketServerInstance = () => {
  if (!instance) {
    instance = new WebSocketServer();
  }
  return instance;
};