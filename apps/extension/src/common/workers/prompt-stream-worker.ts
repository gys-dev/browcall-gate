export interface PromptTextSignature {
    nonWsLength: number;
    hash: number;
}

export interface PreparedPromptPayload {
    text: string;
    chunks: string[];
    signature: PromptTextSignature;
    usedWebWorker: boolean;
}

const DEFAULT_MAX_CHUNK_CHARS = 2_500;
const FALLBACK_YIELD_CHARS = 16_384;

export function isWhitespaceCode(code: number): boolean {
    return (
        code <= 32 ||
        code === 160 ||
        code === 8203 ||
        code === 8232 ||
        code === 8233 ||
        code === 65279
    );
}

export function countNonWhitespace(text: string): number {
    let count = 0;
    for (let i = 0; i < text.length; i++) {
        if (!isWhitespaceCode(text.charCodeAt(i))) {
            count += 1;
        }
    }
    return count;
}

export function computeSignatureSync(text: string): PromptTextSignature {
    let hash = 0x811c9dc5;
    let nonWsLength = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (isWhitespaceCode(code)) continue;
        nonWsLength += 1;
        hash ^= code & 0xff;
        hash = Math.imul(hash, 0x01000193);
        if (code > 0xff) {
            hash ^= (code >>> 8) & 0xff;
            hash = Math.imul(hash, 0x01000193);
        }
    }
    return { nonWsLength, hash: hash >>> 0 };
}

export function splitTextIntoLineAwareChunks(
    text: string,
    maxChunkChars = DEFAULT_MAX_CHUNK_CHARS
): string[] {
    if (!text) return [];
    if (text.length <= maxChunkChars) return [text];

    const chunks: string[] = [];
    let cursor = 0;
    while (cursor < text.length) {
        const remaining = text.length - cursor;
        if (remaining <= maxChunkChars) {
            chunks.push(text.slice(cursor));
            break;
        }

        const windowEnd = cursor + maxChunkChars;
        const newlineIdx = text.lastIndexOf('\n', windowEnd);
        let cut = newlineIdx > cursor + Math.floor(maxChunkChars * 0.35) ? newlineIdx + 1 : windowEnd;
        if (cut <= cursor) cut = windowEnd;

        chunks.push(text.slice(cursor, cut));
        cursor = cut;
    }
    return chunks;
}

async function computeSignatureSliced(text: string): Promise<PromptTextSignature> {
    let hash = 0x811c9dc5;
    let nonWsLength = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (!isWhitespaceCode(code)) {
            nonWsLength += 1;
            hash ^= code & 0xff;
            hash = Math.imul(hash, 0x01000193);
            if (code > 0xff) {
                hash ^= (code >>> 8) & 0xff;
                hash = Math.imul(hash, 0x01000193);
            }
        }
        if (i > 0 && i % FALLBACK_YIELD_CHARS === 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
    }
    return { nonWsLength, hash: hash >>> 0 };
}

async function splitTextSliced(
    text: string,
    maxChunkChars = DEFAULT_MAX_CHUNK_CHARS
): Promise<string[]> {
    if (!text) return [];
    if (text.length <= maxChunkChars) return [text];

    const chunks: string[] = [];
    let cursor = 0;
    let iterations = 0;
    while (cursor < text.length) {
        const remaining = text.length - cursor;
        if (remaining <= maxChunkChars) {
            chunks.push(text.slice(cursor));
            break;
        }
        const windowEnd = cursor + maxChunkChars;
        const newlineIdx = text.lastIndexOf('\n', windowEnd);
        let cut = newlineIdx > cursor + Math.floor(maxChunkChars * 0.35) ? newlineIdx + 1 : windowEnd;
        if (cut <= cursor) cut = windowEnd;

        chunks.push(text.slice(cursor, cut));
        cursor = cut;
        iterations += 1;
        if (iterations % 6 === 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
    }
    return chunks;
}

const WORKER_SCRIPT = `
function isWs(code) {
  return code <= 32 || code === 160 || code === 8203 || code === 8232 || code === 8233 || code === 65279;
}
function computeSig(text) {
  var hash = 0x811c9dc5;
  var nonWsLength = 0;
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (isWs(code)) continue;
    nonWsLength += 1;
    hash ^= (code & 0xff);
    hash = Math.imul(hash, 0x01000193);
    if (code > 0xff) {
      hash ^= ((code >>> 8) & 0xff);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return { nonWsLength: nonWsLength, hash: hash >>> 0 };
}
function splitChunks(text, maxChunkChars) {
  if (!text) return [];
  if (text.length <= maxChunkChars) return [text];
  var chunks = [];
  var cursor = 0;
  while (cursor < text.length) {
    var remaining = text.length - cursor;
    if (remaining <= maxChunkChars) {
      chunks.push(text.slice(cursor));
      break;
    }
    var windowEnd = cursor + maxChunkChars;
    var newlineIdx = text.lastIndexOf('\\n', windowEnd);
    var cut = newlineIdx > cursor + Math.floor(maxChunkChars * 0.35) ? newlineIdx + 1 : windowEnd;
    if (cut <= cursor) cut = windowEnd;
    chunks.push(text.slice(cursor, cut));
    cursor = cut;
  }
  return chunks;
}
self.onmessage = function(ev) {
  var msg = ev.data || {};
  var id = msg.id;
  try {
    if (msg.op === 'prepare') {
      var text = typeof msg.text === 'string' ? msg.text : '';
      var maxChunkChars = msg.maxChunkChars || 2500;
      self.postMessage({
        id: id,
        ok: true,
        result: {
          text: text,
          chunks: splitChunks(text, maxChunkChars),
          signature: computeSig(text)
        }
      });
    } else if (msg.op === 'assemble') {
      var rawChunks = Array.isArray(msg.rawChunks) ? msg.rawChunks : [];
      var joined = rawChunks.join('');
      var maxChars = msg.maxChunkChars || 2500;
      self.postMessage({
        id: id,
        ok: true,
        result: {
          text: joined,
          chunks: splitChunks(joined, maxChars),
          signature: computeSig(joined)
        }
      });
    } else if (msg.op === 'signature') {
      var input = typeof msg.text === 'string' ? msg.text : '';
      self.postMessage({
        id: id,
        ok: true,
        result: computeSig(input)
      });
    } else {
      self.postMessage({ id: id, ok: false, error: 'Unknown worker op' });
    }
  } catch (err) {
    self.postMessage({ id: id, ok: false, error: String(err && err.message ? err.message : err) });
  }
};
`;

interface PendingWorkerJob<T> {
    resolve: (val: T) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

/**
 * Offloads large prompt assembly, chunk splitting, and whitespace-insensitive
 * signature verification to an inline Web Worker, falling back transparently to
 * time-sliced async execution if host-page CSP blocks Blob Workers.
 */
export class PromptStreamWorkerClient {
    private worker: Worker | null = null;
    private blobUrl: string | null = null;
    private workerDisabled = false;
    private cspBlocked = false;
    private workerVerified = false;
    private nextJobId = 1;
    private pending = new Map<number, PendingWorkerJob<any>>();

    private ensureWorker(): Worker | null {
        if (this.workerDisabled || this.cspBlocked) return null;
        if (this.worker) return this.worker;

        if (
            typeof Worker === 'undefined' ||
            typeof Blob === 'undefined' ||
            typeof URL === 'undefined' ||
            typeof URL.createObjectURL !== 'function'
        ) {
            this.workerDisabled = true;
            return null;
        }

        try {
            const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
            this.blobUrl = URL.createObjectURL(blob);
            const worker = new Worker(this.blobUrl);

            worker.onmessage = (ev: MessageEvent) => {
                const payload = ev.data || {};
                const job = this.pending.get(payload.id);
                if (!job) return;
                clearTimeout(job.timer);
                this.pending.delete(payload.id);
                if (payload.ok) {
                    this.workerVerified = true;
                    job.resolve(payload.result);
                } else {
                    job.reject(new Error(payload.error || 'Worker task failed'));
                }
            };

            worker.onerror = () => {
                // CSP or runtime blocked the blob worker; permanently switch to sliced async fallback
                this.cspBlocked = true;
                this.disableAndRejectPending('Web Worker blocked or errored');
            };

            this.worker = worker;
            return worker;
        } catch {
            this.disableAndRejectPending('Web Worker initialization blocked');
            return null;
        }
    }

    private disableAndRejectPending(reason: string): void {
        this.workerDisabled = true;
        this.cleanupWorkerResources();
        for (const [id, job] of Array.from(this.pending.entries())) {
            clearTimeout(job.timer);
            this.pending.delete(id);
            job.reject(new Error(reason));
        }
    }

    private cleanupWorkerResources(): void {
        if (this.worker) {
            try {
                this.worker.terminate();
            } catch {
                // ignore
            }
            this.worker = null;
        }
        if (this.blobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            try {
                URL.revokeObjectURL(this.blobUrl);
            } catch {
                // ignore
            }
            this.blobUrl = null;
        }
    }

    private runWorkerOp<T>(payload: Record<string, unknown>, timeoutMs = 5_000): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const worker = this.ensureWorker();
            if (!worker) {
                reject(new Error('Web Worker unavailable'));
                return;
            }
            const id = this.nextJobId++;
            const effectiveTimeout = this.workerVerified ? timeoutMs : Math.min(timeoutMs, 1_500);
            const timer = setTimeout(() => {
                if (!this.workerVerified) {
                    this.cspBlocked = true;
                    this.disableAndRejectPending('Web Worker timed out before responding');
                    return;
                }
                this.pending.delete(id);
                reject(new Error('Web Worker op timed out'));
            }, effectiveTimeout);

            this.pending.set(id, { resolve, reject, timer });
            try {
                worker.postMessage({ ...payload, id });
            } catch (err) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
    }

    public async prepareChunks(
        text: string,
        maxChunkChars = DEFAULT_MAX_CHUNK_CHARS
    ): Promise<PreparedPromptPayload> {
        if (text.length <= maxChunkChars) {
            return {
                text,
                chunks: text ? [text] : [],
                signature: computeSignatureSync(text),
                usedWebWorker: false,
            };
        }

        try {
            const result = await this.runWorkerOp<{
                text: string;
                chunks: string[];
                signature: PromptTextSignature;
            }>({
                op: 'prepare',
                text,
                maxChunkChars,
            });
            return { ...result, usedWebWorker: true };
        } catch {
            const chunks = await splitTextSliced(text, maxChunkChars);
            const signature = await computeSignatureSliced(text);
            return {
                text,
                chunks,
                signature,
                usedWebWorker: false,
            };
        }
    }

    public async assembleStream(
        rawChunks: string[],
        maxChunkChars = DEFAULT_MAX_CHUNK_CHARS
    ): Promise<PreparedPromptPayload> {
        try {
            const result = await this.runWorkerOp<{
                text: string;
                chunks: string[];
                signature: PromptTextSignature;
            }>({
                op: 'assemble',
                rawChunks,
                maxChunkChars,
            });
            return { ...result, usedWebWorker: true };
        } catch {
            const text = rawChunks.join('');
            const chunks = await splitTextSliced(text, maxChunkChars);
            const signature = await computeSignatureSliced(text);
            return {
                text,
                chunks,
                signature,
                usedWebWorker: false,
            };
        }
    }

    public async computeSignature(text: string): Promise<PromptTextSignature> {
        if (text.length <= FALLBACK_YIELD_CHARS) {
            return computeSignatureSync(text);
        }
        try {
            return await this.runWorkerOp<PromptTextSignature>({
                op: 'signature',
                text,
            });
        } catch {
            return computeSignatureSliced(text);
        }
    }

    public destroy(): void {
        this.disableAndRejectPending('PromptStreamWorkerClient destroyed');
        if (!this.cspBlocked) {
            this.workerDisabled = false;
        }
    }
}
