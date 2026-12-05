/// <reference types="chrome"/>

import { ConnectWindowEnum, TabSession, WSPayload, CommuteEvent } from 'interfaces';
import { log, sleep } from '../common/utils';
import { getTabSession } from '../common/window-session';
import { WSSingleton } from '../common/ws-singleton';
import { Host, StartPayload } from '../common/interface';
import { ensureStatusOverlay, setOccupied } from '../common/dom';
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
	SelectorTestResult,
	SelectorValue,
	subscribeSelectorChanges,
	updateSingleSelector,
	validateSelectorValue,
} from '../common/selectors';

export abstract class ContentAppAbstract {
	abstract readonly host: Host;

	protected socket!: WebSocket;
	protected observer?: MutationObserver;
	protected lastText = '';
	protected stopped = false;
	protected dom: HTMLElement | null = null;
	protected outputFormat = 'plain';
	protected windowSession: TabSession | null = null;
	protected selectors: ProviderSelectorMap = {};
	private messageUuid?: string;
	private unsubscribeSelectors?: () => void;
	private heartbeatTimer?: ReturnType<typeof setInterval>;
	private wsConnected = false;

	private taskQueue: StartPayload[] = [];
	private isProcessingQueue = false;
	private currentTaskResolver: (() => void) | null = null;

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
		if (!this.wsConnected) {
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
		this.socket = WSSingleton.getSocket();
		WSSingleton.onOpen(() => log('WS connected'));
		WSSingleton.onError((err) => log('WS error', err));
		WSSingleton.onClose(() => {
			log('WS closed – reconnecting');
		});
		WSSingleton.onMessage((e) => {
			if (typeof e.data !== 'string') return;
			try {
				const wsPayload = JSON.parse(e.data) as WSPayload<any>;
				if (wsPayload.type === CommuteEvent.Chat && wsPayload.data) {
					this.enqueueTask(wsPayload.data);
				} else if (wsPayload.type === CommuteEvent.DomInspect) {
					void this.handleDomInspectRequest(wsPayload.data);
				} else if (wsPayload.type === CommuteEvent.SelectorUpdate) {
					void this.handleSelectorUpdateRequest(wsPayload.data);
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

	protected enqueueTask(payload: StartPayload) {
		log("Enqueuing task:", payload.uuid);
		this.taskQueue.push(payload);
		this.processQueue();
	}

	private async processQueue() {
		if (this.isProcessingQueue) return;
		this.isProcessingQueue = true;

		while (this.taskQueue.length > 0) {
			const currentTask = this.taskQueue[0];
			this.setUUID(currentTask.uuid);
			this.lastText = '';
			this.stopped = false;

			log("Processing task from queue:", currentTask.uuid);

			// Wait until tab session is retrieved and tab is allowed to start
			let allowed = await this.allowToStart();
			while (!allowed) {
				await sleep(500);
				allowed = await this.allowToStart();
			}

			await this.occupyTab();

			await new Promise<void>((resolve) => {
				const timeoutId = setTimeout(() => {
					log("Task safety timeout reached for:", currentTask.uuid);
					this.send({ type: 'stop' });
					this.finishTask();
				}, 120000);

				this.currentTaskResolver = () => {
					clearTimeout(timeoutId);
					resolve();
				};

				this.start(currentTask).catch((err) => {
					log("Error starting task:", err);
					this.send({ type: 'stop' });
					this.finishTask();
				});
			});

			await this.releaseTab();
			this.taskQueue.shift();
		}

		this.isProcessingQueue = false;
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

	retrieveInternalTabSession() {
		getTabSession().then((session) => {
			if (session) {
				this.windowSession = session;
				log("Retrieved tab session:", this.windowSession);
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

	protected async allowToStart() {
		if (!this.windowSession) {
			return false;
		}
		const allowToStart = await chrome.runtime.sendMessage({
			source: ConnectWindowEnum.PollingSession,
			payload: {
				socketPort: this.windowSession.socketPort,
				tabId: this.windowSession.tabId,
				uuid: this.messageUuid
			}
		});
		log("Allow to start?", allowToStart);
		return allowToStart;
	}

	protected async occupyTab() {
		setOccupied(true);
		if (!this.windowSession) {
			return false;
		}
		const occupy = await chrome.runtime.sendMessage({
			source: ConnectWindowEnum.Occupied,
			payload: {
				tabId: this.windowSession.tabId,
				socketPort: this.windowSession.socketPort,
				uuid: this.messageUuid
			}
		});

		return occupy;
	}

	protected async releaseTab() {
		setOccupied(false);
		if (!this.windowSession) {
			return false;
		}
		const release = await chrome.runtime.sendMessage({
			source: ConnectWindowEnum.Available,
			payload: {
				tabId: this.windowSession.tabId,
				socketPort: this.windowSession.socketPort,
			}
		});
		this.messageUuid = '';
		return release;
	}
}
