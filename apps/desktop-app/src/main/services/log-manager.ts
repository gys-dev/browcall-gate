import * as fs from 'fs';
import * as path from 'path';
import { LogChunkEvent } from 'interfaces';
import { BROWCALL_LOGS_DIR } from './config-store';

const MAX_BUFFER_LINES = 1000;
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_REGEX = /\x1B\[[0-9;]*[a-zA-Z]/g;

function sanitizeLogId(sourceId: string): string {
  return sourceId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export class LogManager {
  private buffers = new Map<string, string[]>();
  private tailOffsets = new Map<string, number>();
  private tailTimer: NodeJS.Timeout | null = null;
  private listeners = new Set<(event: LogChunkEvent) => void>();

  constructor(private readonly logsDir = BROWCALL_LOGS_DIR) {
    fs.mkdirSync(this.logsDir, { recursive: true });
  }

  public getLogFilePath(sourceId: string): string {
    return path.join(this.logsDir, `${sanitizeLogId(sourceId)}.log`);
  }

  public onChunk(listener: (event: LogChunkEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(sourceId: string, lines: string[]): void {
    if (lines.length === 0) return;
    const event: LogChunkEvent = { sourceId, lines };
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private pushToBuffer(sourceId: string, lines: string[]): void {
    if (lines.length === 0) return;
    const existing = this.buffers.get(sourceId) || [];
    const next = existing.concat(lines);
    if (next.length > MAX_BUFFER_LINES) {
      next.splice(0, next.length - MAX_BUFFER_LINES);
    }
    this.buffers.set(sourceId, next);
  }

  public append(sourceId: string, rawText: string, writeToFile = true): void {
    const cleanText = rawText.replace(ANSI_ESCAPE_REGEX, '');
    const lines = cleanText
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length === 0) return;

    const timestamp = new Date().toISOString().slice(11, 19);
    const formatted = lines.map((line) => `[${timestamp}] ${line}`);

    if (writeToFile) {
      const filePath = this.getLogFilePath(sourceId);
      try {
        if (fs.existsSync(filePath)) {
          const stat = fs.statSync(filePath);
          if (stat.size > MAX_LOG_FILE_BYTES) {
            const rotated = `${filePath}.1`;
            if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
            fs.renameSync(filePath, rotated);
            this.tailOffsets.set(sourceId, 0);
          }
        }
        fs.appendFileSync(filePath, `${formatted.join('\n')}\n`, 'utf8');
        this.tailOffsets.set(sourceId, fs.statSync(filePath).size);
      } catch {
        // ignore write errors
      }
    }

    this.pushToBuffer(sourceId, formatted);
    this.emit(sourceId, formatted);
  }

  public getLogs(sourceId: string): string[] {
    const cached = this.buffers.get(sourceId);
    if (cached && cached.length > 0) {
      return [...cached];
    }

    const filePath = this.getLogFilePath(sourceId);
    if (!fs.existsSync(filePath)) return [];

    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content
        .split(/\r?\n/)
        .filter((l) => l.length > 0)
        .slice(-MAX_BUFFER_LINES);
      this.buffers.set(sourceId, lines);
      this.tailOffsets.set(sourceId, fs.statSync(filePath).size);
      return [...lines];
    } catch {
      return [];
    }
  }

  public clearLogs(sourceId: string): void {
    this.buffers.set(sourceId, []);
    const filePath = this.getLogFilePath(sourceId);
    try {
      if (fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, '', 'utf8');
      }
      this.tailOffsets.set(sourceId, 0);
    } catch {
      // ignore
    }
  }

  public startTailPolling(sourceIdsProvider: () => string[]): void {
    if (this.tailTimer) return;
    this.tailTimer = setInterval(() => {
      for (const sourceId of sourceIdsProvider()) {
        this.pollFile(sourceId);
      }
    }, 1500);
    this.tailTimer.unref();
  }

  public stopTailPolling(): void {
    if (this.tailTimer) {
      clearInterval(this.tailTimer);
      this.tailTimer = null;
    }
  }

  private pollFile(sourceId: string): void {
    const filePath = this.getLogFilePath(sourceId);
    if (!fs.existsSync(filePath)) return;

    try {
      const stat = fs.statSync(filePath);
      const prevOffset = this.tailOffsets.get(sourceId) ?? stat.size;
      if (stat.size <= prevOffset) {
        if (stat.size < prevOffset) {
          this.tailOffsets.set(sourceId, stat.size);
        }
        return;
      }

      const fd = fs.openSync(filePath, 'r');
      const length = stat.size - prevOffset;
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, prevOffset);
      fs.closeSync(fd);

      this.tailOffsets.set(sourceId, stat.size);
      const lines = buf
        .toString('utf8')
        .split(/\r?\n/)
        .filter((l) => l.length > 0);
      if (lines.length > 0) {
        this.pushToBuffer(sourceId, lines);
        this.emit(sourceId, lines);
      }
    } catch {
      // ignore read errors
    }
  }
}
