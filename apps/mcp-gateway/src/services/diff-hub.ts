import { DiffEvent, DiffFilter } from 'interfaces';

interface StoredDiffEvent {
  event: DiffEvent;
  timestampMs: number;
  expiresAt: number;
}

type DiffSubscriber = {
  filter: DiffFilter;
  handler: (event: DiffEvent) => void;
};

export interface DiffHubOptions {
  maxEvents?: number;
  ttlMs?: number;
}

export function matchesDiffFilter(event: DiffEvent, filter: DiffFilter): boolean {
  // Explicit workspaceId must match strictly and never fall back to another workspace
  if (filter.workspaceId && event.workspaceId !== filter.workspaceId) {
    return false;
  }
  if (filter.connectionId && event.connectionId !== filter.connectionId) {
    return false;
  }
  if (filter.bridgeId && event.bridgeId !== filter.bridgeId) {
    return false;
  }
  return true;
}

export class DiffHub {
  private readonly maxEvents: number;
  private readonly ttlMs: number;
  private events: StoredDiffEvent[] = [];
  private subscribers = new Set<DiffSubscriber>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(options: DiffHubOptions = {}) {
    this.maxEvents = options.maxEvents ?? 50;
    this.ttlMs = options.ttlMs ?? 60_000;
  }

  public publish(event: DiffEvent): void {
    const now = Date.now();
    this.pruneExpired(now);

    const parsedTs = Date.parse(event.timestamp);
    this.events.push({
      event,
      timestampMs: Number.isNaN(parsedTs) ? now : parsedTs,
      expiresAt: now + this.ttlMs,
    });

    while (this.events.length > this.maxEvents) {
      this.events.shift();
    }

    this.ensureSweepTimer();

    for (const subscriber of this.subscribers) {
      if (matchesDiffFilter(event, subscriber.filter)) {
        try {
          subscriber.handler(event);
        } catch (err) {
          console.error('[DiffHub] Subscriber error:', err);
        }
      }
    }
  }

  public subscribe(filter: DiffFilter, handler: (event: DiffEvent) => void): () => void {
    const subscriber: DiffSubscriber = { filter, handler };
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  public query(
    filter: DiffFilter,
    options: { sinceMs?: number; drain?: boolean } = {}
  ): DiffEvent[] {
    this.pruneExpired(Date.now());
    const matched: DiffEvent[] = [];
    const remaining: StoredDiffEvent[] = [];

    for (const entry of this.events) {
      const matches =
        matchesDiffFilter(entry.event, filter) &&
        (options.sinceMs === undefined || entry.timestampMs > options.sinceMs);

      if (matches) {
        matched.push(entry.event);
        if (!options.drain) {
          remaining.push(entry);
        }
      } else {
        remaining.push(entry);
      }
    }

    if (options.drain) {
      this.events = remaining;
      if (this.events.length === 0) {
        this.stopSweepTimer();
      }
    }

    return matched;
  }

  public clear(filter: DiffFilter = {}): number {
    const hasFilter = Boolean(filter.workspaceId || filter.connectionId || filter.bridgeId);
    if (!hasFilter) {
      const count = this.events.length;
      this.events = [];
      this.stopSweepTimer();
      return count;
    }

    const before = this.events.length;
    this.events = this.events.filter((entry) => !matchesDiffFilter(entry.event, filter));
    if (this.events.length === 0) {
      this.stopSweepTimer();
    }
    return before - this.events.length;
  }

  public getSubscriberCount(): number {
    return this.subscribers.size;
  }

  public getBufferedCount(): number {
    this.pruneExpired(Date.now());
    return this.events.length;
  }

  private pruneExpired(now: number): void {
    if (this.events.length === 0) return;
    this.events = this.events.filter((entry) => entry.expiresAt > now);
    if (this.events.length === 0) {
      this.stopSweepTimer();
    }
  }

  private ensureSweepTimer(): void {
    if (this.sweepTimer || this.events.length === 0) return;
    this.sweepTimer = setInterval(() => {
      this.pruneExpired(Date.now());
    }, Math.min(this.ttlMs, 15_000));
    if (typeof this.sweepTimer.unref === 'function') {
      this.sweepTimer.unref();
    }
  }

  private stopSweepTimer(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }
}
