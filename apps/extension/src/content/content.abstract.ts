/// <reference types="chrome"/>

import { ConnectWindowEnum, TabSession, WSPayload, CommuteEvent } from 'interfaces';
import { log, sleep } from '../common/utils';
import { getTabSession } from '../common/window-session';
import { WSSingleton } from '../common/ws-singleton';
import { Host, StartPayload } from '../common/interface';
import { ensureStatusOverlay, setOccupied, updateWorkspace } from '../common/dom';
import { PromptStreamWorkerClient } from '../common/workers/prompt-stream-worker';
import {
	captureDomInspection,
	DEFAULT_SELECTORS,
	DomInspectionOptions,
	evaluateProviderSelectors,
	getResolvedSelectors,
	joinSelectorValue,
	normalizeSelectorList,
	ProviderSelectorMap,
	resetProviderSelectors,
	saveProviderSelectors,
	SELECTOR_FIELD_META,
	SelectorTestResult,
	SelectorValue,
	subscribeSelectorChanges,
	updateSingleSelector,
	validateSelectorValue,
} from '../common/selectors';

export abstract class ContentAppAbstract {
	abstract readonly host: Host;

	protected socket: WebSocket | null = null;
	protected observer?: MutationObserver;
	protected lastText = '';
	protected stopped = false;
	protected dom: HTMLElement | null = null;
	protected outputFormat = 'plain';
	protected windowSession: TabSession | null = null;
	protected selectors: ProviderSelectorMap = {};
	protected boundWorkspaceId?: string;
	private messageUuid?: string;
	private unsubscribeSelectors?: () => void;
	private heartbeatTimer?: ReturnType<typeof setInterval>;
	private wsConnected = false;
	private boundSockets = new WeakSet<WebSocket>();

	private taskQueue: StartPayload[] = [];
	private isProcessingQueue = false;
	private contextInvalidated = false;
	private currentTaskResolver: (() => void) | null = null;
	private currentTaskTimeoutReset?: (extraMs?: number) => void;
	protected promptStreamWorker = new PromptStreamWorkerClient();
	private incomingStreams = new Map<
		string,
		{
			meta: Omit<StartPayload, 'text'>;
			rawChunks: string[];
			totalChunks?: number;
		}
	>();
	private cancelledStreamUuids = new Set<string>();

	/**
	 * Return resolved selectors as a flat key -> CSS string map.
	 */
	getSelectors(): Record<string, string> {
		const resolved = this.getResolvedSelectorMap();
		const flat: Record<string, string> = {};
		for (const [key, value] of Object.entries(resolved)) {
			flat[key] = joinSelectorValue(value);
		}
		return flat;
	}

	protected getResolvedSelectorMap(): ProviderSelectorMap {
		if (Object.keys(this.selectors).length > 0) {
			return this.selectors;
		}
		return DEFAULT_SELECTORS[this.host] || {};
	}

	protected getSelector(key: string): string {
		const map = this.getResolvedSelectorMap();
		return joinSelectorValue(map[key]);
	}

	protected getSelectorList(key: string): string[] {
		const map = this.getResolvedSelectorMap();
		return normalizeSelectorList(map[key]);
	}

	protected queryFirst(keyOrSelectors: string | readonly string[]): Element | null {
		const list = typeof keyOrSelectors === 'string'
			? this.getSelectorList(keyOrSelectors)
			: keyOrSelectors;

		for (const selector of list) {
			if (!selector) continue;
			try {
				const element = document.querySelector(selector);
				if (element) return element;
			} catch (err) {
				log('Invalid selector skipped:', selector, err);
			}
		}
		return null;
	}

	protected queryAll(key: string): Element[] {
		const selector = this.getSelector(key);
		if (!selector) return [];
		try {
			return Array.from(document.querySelectorAll(selector));
		} catch (err) {
			log('Invalid selector skipped:', selector, err);
			return [];
		}
	}

	async loadSelectors(): Promise<void> {
		if (!Object.keys(this.selectors).length) {
			this.selectors = { ...(DEFAULT_SELECTORS[this.host] || {}) };
		}
		try {
			this.selectors = await getResolvedSelectors(this.host);
		} catch (err) {
			log('Failed to load selector overrides, using defaults:', err);
		}

		this.unsubscribeSelectors?.();
		this.unsubscribeSelectors = subscribeSelectorChanges(this.host, (resolved) => {
			log('Hot-reloading selectors for', this.host, resolved);
			this.selectors = resolved;
		});
	}

	testSelectors(): SelectorTestResult[] {
		return evaluateProviderSelectors(this.host, this.getResolvedSelectorMap(), document);
	}

	/**
	 * Extract response text and citations from DOM
	 */
	abstract extractResponseText(): Promise<{ text: string; citations: any[] }>;

	/**
	 * Check if response is complete
	 */
	abstract isResponseComplete(): boolean;

	/**
	 * Set mode (e.g., Search, Research, Labs)
	 */
	abstract setMode(mode: any): Promise<void>;

	/**
	 * Main entry point for sending a prompt
	 */
	abstract start(payload: any): Promise<void>;

	init() {
		log("Initializing ContentApp...");
		void this.loadSelectors();
		if (document.readyState === "loading") {
			document.addEventListener("DOMContentLoaded", () => this.setupUI());
		} else {
			this.setupUI();
		}
	}

	protected updateStatus(message: string, color: string) {
		if (this.dom) {
			this.dom.innerHTML = `<div style="color: ${color};">${message}</div>`;
		}
	}

	protected setupUI() {
		log("Setting up ContentApp UI...");
		this.dom = ensureStatusOverlay();

		this.retrieveInternalTabSession();
		const currentSocket = WSSingleton.getSocket();
		if (!this.wsConnected || this.socket !== currentSocket) {
			this.connect();
			this.wsConnected = true;
		}
		if (!this.heartbeatTimer) {
			this.heartbeatTimer = setInterval(() => this.sendHeartbeat(), 30000);
		}
	}

	protected sendHeartbeat() {
		if (this.socket && this.socket.readyState === WebSocket.OPEN) {
			this.socket.send(JSON.stringify({ type: "heartbeat" }));
		}
	}

	protected connect() {
		const socket = WSSingleton.getSocket();
		this.socket = socket;
		if (this.boundSockets.has(socket)) {
			return;
		}
		this.boundSockets.add(socket);
		socket.addEventListener('open', () => log('WS connected'));
		socket.addEventListener('error', (err) => log('WS error', err));
		socket.addEventListener('close', () => {
			log('WS closed – reconnecting');
			if (this.socket === socket) {
				this.wsConnected = false;
			}
			this.abortActiveTasks();
		});
		socket.addEventListener('message', (e) => {
			if (typeof e.data !== 'string') return;
			try {
				const wsPayload = JSON.parse(e.data) as WSPayload<any>;
				if (wsPayload.type === CommuteEvent.Chat && wsPayload.data) {
					this.enqueueTask(wsPayload.data);
				} else if (wsPayload.type === CommuteEvent.ChatStreamStart && wsPayload.data?.uuid) {
					const uuid = String(wsPayload.data.uuid);
					this.cancelledStreamUuids.delete(uuid);
					this.incomingStreams.set(uuid, {
						meta: {
							uuid,
							outputFormat: wsPayload.data.outputFormat,
							mode: wsPayload.data.mode,
						},
						rawChunks: [],
						totalChunks:
							typeof wsPayload.data.totalChunks === 'number'
								? wsPayload.data.totalChunks
								: undefined,
					});
				} else if (wsPayload.type === CommuteEvent.ChatStreamChunk && wsPayload.data?.uuid) {
					const uuid = String(wsPayload.data.uuid);
					const stream = this.incomingStreams.get(uuid);
					if (stream && typeof wsPayload.data.chunk === 'string') {
						if (typeof wsPayload.data.index === 'number') {
							stream.rawChunks[wsPayload.data.index] = wsPayload.data.chunk;
						} else {
							stream.rawChunks.push(wsPayload.data.chunk);
						}
					}
				} else if (wsPayload.type === CommuteEvent.ChatStreamEnd && wsPayload.data?.uuid) {
					const uuid = String(wsPayload.data.uuid);
					const stream = this.incomingStreams.get(uuid);
					if (stream) {
						this.incomingStreams.delete(uuid);
						void this.finalizeIncomingStream(stream.meta, stream.rawChunks);
					}
				} else if (wsPayload.type === CommuteEvent.CancelChat && wsPayload.data?.uuid) {
					this.cancelTaskByUuid(String(wsPayload.data.uuid));
				} else if (wsPayload.type === CommuteEvent.DomInspect) {
					void this.handleDomInspectRequest(wsPayload.data);
				} else if (wsPayload.type === CommuteEvent.SelectorUpdate) {
					void this.handleSelectorUpdateRequest(wsPayload.data);
				} else if (wsPayload.type === CommuteEvent.SelectorHealthCheck) {
					void this.handleSelectorHealthCheck(wsPayload.data);
				} else if (wsPayload.type === CommuteEvent.WorkspaceBind) {
					this.handleWorkspaceBind(wsPayload.data);
				}
			} catch (err) {
				log('Invalid WS message', err);
			}
		});
	}

	private sendControlResponse(type: CommuteEvent, payload: Record<string, unknown>) {
		if (this.socket && this.socket.readyState === WebSocket.OPEN) {
			this.socket.send(JSON.stringify({ type, data: payload }));
		}
	}

	protected sendWsRpc<T = Record<string, unknown>>(
		requestType: CommuteEvent,
		responseType: CommuteEvent,
		payload: Record<string, unknown> = {},
		timeoutMs = 15_000
	): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const rpcSocket = this.socket;
			if (!rpcSocket || rpcSocket.readyState !== WebSocket.OPEN) {
				reject(new Error('WebSocket is not connected'));
				return;
			}

			const requestId =
				typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
					? crypto.randomUUID()
					: `${Date.now()}-${Math.random().toString(36).slice(2)}`;

			const cleanup = () => {
				clearTimeout(timer);
				rpcSocket.removeEventListener('message', onMessage);
				rpcSocket.removeEventListener('close', onClose);
			};

			const onClose = () => {
				cleanup();
				reject(new Error('WebSocket closed before RPC response'));
			};

			const onMessage = (ev: MessageEvent) => {
				if (typeof ev.data !== 'string') return;
				try {
					const msg = JSON.parse(ev.data) as WSPayload<any>;
					if (msg.type === responseType && msg.data?.requestId === requestId) {
						cleanup();
						if (msg.data?.ok === false) {
							reject(new Error(msg.data?.error || 'WS RPC failed'));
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
				reject(new Error(`Timed out waiting for ${responseType}`));
			}, timeoutMs);

			rpcSocket.addEventListener('message', onMessage);
			rpcSocket.addEventListener('close', onClose);
			rpcSocket.send(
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

	protected isTaskBusy(): boolean {
		return this.isProcessingQueue;
	}

	protected extendTaskTimeout(extraMs = 120_000): void {
		this.currentTaskTimeoutReset?.(extraMs);
	}

	protected async onAfterTaskComplete(_completedTask: StartPayload): Promise<void> {
		// Override in provider subclasses (e.g., OpenAIContentApp) for post-turn rotation.
	}

	async getContextStatus(): Promise<Record<string, unknown>> {
		return { supported: false, host: this.host };
	}

	async triggerManualContextRotate(): Promise<{ ok: boolean; error?: string }> {
		return { ok: false, error: `Context auto-switch is not implemented for ${this.host}` };
	}

	async triggerManualSummary(
		_targetSlot?: 'project_info' | 'current_task'
	): Promise<{ ok: boolean; slot?: 'project_info' | 'current_task'; error?: string }> {
		return { ok: false, error: `In-chat summary is not implemented for ${this.host}` };
	}

	private async handleSelectorHealthCheck(payload: { requestId?: string } | undefined) {
		const requestId = payload?.requestId;
		try {
			const selectors = await getResolvedSelectors(this.host);
			this.selectors = selectors;
			const health = this.testSelectors();
			const requiredKeys = new Set(
				(SELECTOR_FIELD_META[this.host] || [])
					.filter((meta) => meta.required)
					.map((meta) => meta.key)
			);
			const missingRequired = health
				.filter((item) => requiredKeys.has(item.key) && item.matchCount === 0)
				.map((item) => item.key);
			this.sendControlResponse(CommuteEvent.SelectorHealthCheckResponse, {
				requestId,
				ok: true,
				healthy: missingRequired.length === 0,
				missingRequired,
				tabId: this.windowSession?.tabId,
				host: this.host,
				workspaceId: this.boundWorkspaceId,
				health,
			});
		} catch (err) {
			this.sendControlResponse(CommuteEvent.SelectorHealthCheckResponse, {
				requestId,
				ok: false,
				healthy: false,
				tabId: this.windowSession?.tabId,
				host: this.host,
				error: err instanceof Error ? err.message : 'Selector health check failed',
			});
		}
	}

	public setBoundWorkspaceId(workspaceId?: string, projectDir?: string) {
		const normalized = typeof workspaceId === 'string' ? workspaceId.trim() : '';
		this.boundWorkspaceId = normalized || undefined;
		updateWorkspace(this.boundWorkspaceId, projectDir, this.dom);
	}

	private handleWorkspaceBind(payload: { requestId?: string; workspaceId?: string; projectDir?: string } | undefined) {
		const requestId = payload?.requestId;
		const workspaceId = typeof payload?.workspaceId === 'string' ? payload.workspaceId.trim() : '';
		const projectDir = typeof payload?.projectDir === 'string' ? payload.projectDir.trim() : '';
		this.boundWorkspaceId = workspaceId || undefined;
		updateWorkspace(this.boundWorkspaceId, projectDir, this.dom);
		if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
			try {
				void chrome.runtime.sendMessage({
					source: ConnectWindowEnum.UpdateSessionWorkspace,
					payload: {
						tabId: this.windowSession?.tabId,
						workspaceId: this.boundWorkspaceId,
						...(projectDir ? { projectDir } : {}),
					},
				}).catch(() => undefined);
			} catch {
				// ignore runtime messaging errors in non-extension contexts
			}
		}
		this.sendControlResponse(CommuteEvent.WorkspaceBindResponse, {
			requestId,
			ok: true,
			tabId: this.windowSession?.tabId,
			host: this.host,
			workspaceId: this.boundWorkspaceId,
			...(projectDir ? { projectDir } : {}),
		});
	}

	private async handleDomInspectRequest(payload: (DomInspectionOptions & { requestId?: string }) | undefined) {
		const requestId = payload?.requestId;
		try {
			const selectors = await getResolvedSelectors(this.host);
			this.selectors = selectors;
			const snapshot = captureDomInspection(this.host, selectors, payload, document);
			this.sendControlResponse(CommuteEvent.DomInspectResponse, {
				requestId,
				ok: true,
				tabId: this.windowSession?.tabId,
				...snapshot,
			});
		} catch (err) {
			this.sendControlResponse(CommuteEvent.DomInspectResponse, {
				requestId,
				ok: false,
				tabId: this.windowSession?.tabId,
				host: this.host,
				error: err instanceof Error ? err.message : 'Failed to inspect tab DOM',
			});
		}
	}

	private async handleSelectorUpdateRequest(payload: {
		requestId?: string;
		action?: 'update' | 'reset';
		fieldKey?: string;
		value?: SelectorValue;
		selectors?: ProviderSelectorMap;
	} | undefined) {
		const requestId = payload?.requestId;
		try {
			let updated: ProviderSelectorMap;
			if (payload?.action === 'reset') {
				updated = await resetProviderSelectors(this.host);
			} else if (payload?.fieldKey && payload.value !== undefined) {
				updated = await updateSingleSelector(this.host, payload.fieldKey, payload.value);
			} else if (payload?.selectors && typeof payload.selectors === 'object') {
				for (const [k, v] of Object.entries(payload.selectors)) {
					const check = validateSelectorValue(v);
					if (!check.valid) {
						throw new Error(`Invalid selector for "${k}": ${check.error}`);
					}
				}
				const current = await getResolvedSelectors(this.host);
				updated = await saveProviderSelectors(this.host, {
					...current,
					...payload.selectors,
				});
			} else {
				throw new Error('Provide either action="reset", fieldKey+value, or selectors map');
			}

			this.selectors = updated;
			const health = this.testSelectors();
			this.sendControlResponse(CommuteEvent.SelectorUpdateResponse, {
				requestId,
				ok: true,
				tabId: this.windowSession?.tabId,
				host: this.host,
				selectors: updated,
				health,
			});
		} catch (err) {
			this.sendControlResponse(CommuteEvent.SelectorUpdateResponse, {
				requestId,
				ok: false,
				tabId: this.windowSession?.tabId,
				host: this.host,
				error: err instanceof Error ? err.message : 'Failed to update selectors',
			});
		}
	}

	private async finalizeIncomingStream(
		meta: Omit<StartPayload, 'text'>,
		rawChunks: string[]
	): Promise<void> {
		try {
			const prepared = await this.promptStreamWorker.assembleStream(rawChunks);
			if (this.cancelledStreamUuids.delete(meta.uuid)) {
				return;
			}
			this.enqueueTask({
				...meta,
				text: prepared.text,
				streamChunks: prepared.chunks,
				streamSignature: prepared.signature,
			});
		} catch (err) {
			log('Failed to assemble streamed prompt:', err);
		}
	}

	public cancelTaskByUuid(uuid: string): void {
		if (!uuid) return;
		this.cancelledStreamUuids.add(uuid);
		this.incomingStreams.delete(uuid);
		this.taskQueue = this.taskQueue.filter((task, index) => index === 0 || task.uuid !== uuid);
		if (this.messageUuid === uuid) {
			log("Cancelling active task:", uuid);
			this.observer?.disconnect();
			this.stopped = true;
			this.lastText = '';
			this.messageUuid = '';
			this.finishTask();
		}
	}

	protected isSessionConnected(): boolean {
		const openState = typeof WebSocket !== 'undefined' ? WebSocket.OPEN : 1;
		return Boolean(
			this.windowSession &&
			this.socket &&
			this.socket.readyState === openState
		);
	}

	protected onDisconnected(): void {
		// Override in provider subclasses to stop background watchers on disconnect.
	}

	protected getCurrentMessageUuid(): string | undefined {
		return this.messageUuid;
	}

	public abortActiveTasks(): void {
		this.taskQueue = [];
		this.incomingStreams.clear();
		this.cancelledStreamUuids.clear();
		this.observer?.disconnect();
		this.stopped = true;
		this.lastText = '';
		this.messageUuid = '';
		this.wsConnected = false;
		this.socket = null;
		this.windowSession = null;
		this.promptStreamWorker.destroy();
		this.onDisconnected();
		setOccupied(false);
		this.finishTask();
	}

	protected enqueueTask(payload: StartPayload) {
		log("Enqueuing task:", payload.uuid);
		if (this.taskQueue.some((t) => t.uuid === payload.uuid)) {
			return;
		}
		this.taskQueue.push(payload);
		void this.processQueue();
	}

	private isExtensionContextInvalidated(err: unknown): boolean {
		const msg = err instanceof Error ? err.message : String(err);
		return /extension context invalidated/i.test(msg);
	}

	private handleInvalidatedContext(): void {
		if (this.contextInvalidated) return;
		this.contextInvalidated = true;
		const activeSocket = this.socket;
		this.send({ type: 'stop' });
		this.abortActiveTasks();
		try {
			activeSocket?.close();
		} catch {
			// ignore
		}
	}

	private async processQueue() {
		if (this.isProcessingQueue) return;
		this.isProcessingQueue = true;

		try {
			while (this.taskQueue.length > 0) {
				const currentTask = this.taskQueue[0];
				this.observer?.disconnect();
				this.setUUID(currentTask.uuid);
				this.lastText = '';
				this.stopped = false;

				log("Processing task from queue:", currentTask.uuid);

				// Wait until tab session is retrieved and tab is allowed to start
				let allowed = await this.allowToStart();
				while (!allowed && !this.contextInvalidated && this.taskQueue.length > 0 && this.taskQueue[0]?.uuid === currentTask.uuid) {
					await sleep(500);
					allowed = await this.allowToStart();
				}

				if (this.contextInvalidated || this.taskQueue.length === 0 || this.taskQueue[0]?.uuid !== currentTask.uuid) {
					continue;
				}

				await this.occupyTab();
				if (this.contextInvalidated || this.taskQueue.length === 0 || this.taskQueue[0]?.uuid !== currentTask.uuid) {
					continue;
				}

				await new Promise<void>((resolve) => {
					let timeoutId: ReturnType<typeof setTimeout>;
					const armTimeout = (durationMs: number) => {
						clearTimeout(timeoutId);
						timeoutId = setTimeout(() => {
							log("Task safety timeout reached for:", currentTask.uuid);
							this.send({ type: 'stop' });
							this.finishTask();
						}, durationMs);
					};

					armTimeout(120000);
					this.currentTaskTimeoutReset = (extraMs = 120000) => {
						armTimeout(extraMs);
					};

					this.currentTaskResolver = () => {
						clearTimeout(timeoutId);
						this.currentTaskTimeoutReset = undefined;
						resolve();
					};

					this.start(currentTask).catch((err) => {
						log("Error starting task:", err);
						this.send({ type: 'stop' });
						this.finishTask();
					});
				});

				this.observer?.disconnect();
				const wasAborted = this.taskQueue.length === 0 || this.taskQueue[0]?.uuid !== currentTask.uuid;
				this.messageUuid = '';
				if (!wasAborted) {
					try {
						await this.onAfterTaskComplete(currentTask);
					} catch (err) {
						log("Post-task hook error:", err);
					}
				}

				await this.releaseTab();
				if (this.taskQueue[0]?.uuid === currentTask.uuid) {
					this.taskQueue.shift();
				}
			}
		} catch (err) {
			log("Queue processing error:", err);
			this.send({ type: 'stop' });
			setOccupied(false);
		} finally {
			this.isProcessingQueue = false;
		}
	}

	public finishTask() {
		if (this.currentTaskResolver) {
			const resolve = this.currentTaskResolver;
			this.currentTaskResolver = null;
			resolve();
		}
	}

	protected observe(mutationCallback: (a: MutationRecord[], b: MutationObserver) => void) {
		this.observer?.disconnect();
		this.observer = new MutationObserver(mutationCallback);
		this.observer.observe(document.body, {
			childList: true,
			subtree: true,
			characterData: true,
			attributes: true,
		});
	}

	protected send<T>(payload: WSPayload<T>) {
		if (this.socket && this.socket.readyState === WebSocket.OPEN) {
			this.socket.send(JSON.stringify({ type: payload.type, data: { ...payload.data, uuid: this.messageUuid } }));
		}
	}

	protected onTabSessionReady(_session: TabSession): void {
		// Override in subclasses needing initialization once TabSession is known.
	}

	retrieveInternalTabSession() {
		getTabSession().then((session) => {
			if (session) {
				this.windowSession = session;
				if (typeof session.workspaceId === 'string' && session.workspaceId.trim()) {
					this.boundWorkspaceId = session.workspaceId.trim();
				}
				updateWorkspace(this.boundWorkspaceId, session.projectDir, this.dom);
				log("Retrieved tab session:", this.windowSession);
				this.onTabSessionReady(session);
			} else {
				log("No tab session found.");
			}
		}).catch((error) => {
			log("Error retrieving tab session:", error);
		});
	}

	protected setUUID(uuid: string) {
		this.messageUuid = uuid;
	}

	private async sendTabMessage<T = boolean>(
		source: ConnectWindowEnum,
		payload: Record<string, unknown>,
		fallback: T
	): Promise<T> {
		try {
			return (await chrome.runtime.sendMessage({ source, payload })) as T;
		} catch (err) {
			log(`${source} failed:`, err);
			if (this.isExtensionContextInvalidated(err)) {
				this.handleInvalidatedContext();
			}
			return fallback;
		}
	}

	protected async allowToStart() {
		if (!this.windowSession) return false;
		const allowToStart = await this.sendTabMessage(
			ConnectWindowEnum.PollingSession,
			{
				socketPort: this.windowSession.socketPort,
				tabId: this.windowSession.tabId,
				uuid: this.messageUuid,
			},
			false
		);
		log("Allow to start?", allowToStart);
		return allowToStart;
	}

	protected async occupyTab(label = 'TASK RUNNING') {
		setOccupied(true, label);
		if (!this.windowSession) return false;
		return this.sendTabMessage(
			ConnectWindowEnum.Occupied,
			{
				tabId: this.windowSession.tabId,
				socketPort: this.windowSession.socketPort,
				uuid: this.messageUuid,
			},
			false
		);
	}

	protected async releaseTab() {
		setOccupied(false);
		const prevSession = this.windowSession;
		this.messageUuid = '';
		if (!prevSession) return false;
		return this.sendTabMessage(
			ConnectWindowEnum.Available,
			{
				tabId: prevSession.tabId,
				socketPort: prevSession.socketPort,
			},
			false
		);
	}
}
