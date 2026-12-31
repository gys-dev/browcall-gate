import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { createTwoFilesPatch } from 'diff';
import { DiffEvent, DiffStats } from 'interfaces';
import { JsonRpcRequest, JsonRpcResponse } from '../types';

const MAX_FILE_BYTES = 1024 * 1024; // 1 MB safety cap
const MAX_PATCH_CHARS = 32_768; // 32 KB per file event
const BINARY_CHECK_BYTES = 8192;

const MUTATING_FILE_TOOLS = new Set([
  'write_file',
  'write_text_file',
  'edit_file',
  'edit_text_file',
  'create_file',
  'append_file',
  'patch_file',
  'replace_in_file',
  'update_file',
  'save_file',
  'move_file',
  'delete_file',
  'remove_file',
  'str_replace',
  'str_replace_editor',
]);

interface CapturedFileState {
  resolvedPath: string;
  relativePath: string;
  oldContent: string | null;
  skipped: boolean;
}

export interface DiffSnapshot {
  toolName: string;
  files: CapturedFileState[];
}

export interface DiffTrackerOptions {
  bridgeId: string;
  workspaceId?: string;
  projectDir: string;
  maxFileBytes?: number;
  maxPatchChars?: number;
}

function normalizeToolName(rawName: string): string {
  const unprefixed = rawName.includes('__')
    ? rawName.slice(rawName.lastIndexOf('__') + 2)
    : rawName;
  return unprefixed.trim().toLowerCase();
}

function extractTargetPaths(args: Record<string, unknown> | undefined): string[] {
  if (!args || typeof args !== 'object') return [];

  const paths: string[] = [];
  const pushIfString = (value: unknown) => {
    if (typeof value === 'string' && value.trim().length > 0) {
      paths.push(value.trim());
    }
  };

  // Single-file tools
  pushIfString(args.path);
  pushIfString(args.file_path);
  pushIfString(args.filePath);
  pushIfString(args.target);
  pushIfString(args.filename);
  pushIfString(args.file);

  // Move / rename tools
  pushIfString(args.source);
  pushIfString(args.destination);
  pushIfString(args.from);
  pushIfString(args.to);
  pushIfString(args.oldPath);
  pushIfString(args.newPath);

  return Array.from(new Set(paths));
}

function resolveRealPathWithFallback(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    // Walk up to nearest existing parent to defeat symlink escapes on new files
    const parent = path.dirname(targetPath);
    if (parent === targetPath) return path.resolve(targetPath);
    return path.join(resolveRealPathWithFallback(parent), path.basename(targetPath));
  }
}

function isBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, BINARY_CHECK_BYTES);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function countPatchStats(patch: string): DiffStats {
  let added = 0;
  let removed = 0;
  const lines = patch.split('\n');

  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed++;
    }
  }

  return { added, removed };
}

function isToolErrorResponse(response: JsonRpcResponse): boolean {
  if (response.error) return true;
  if (response.result && typeof response.result === 'object' && response.result.isError === true) {
    return true;
  }
  return false;
}

export class DiffTracker {
  private readonly bridgeId: string;
  private readonly workspaceId?: string;
  private readonly projectDir: string;
  private readonly realProjectDir: string;
  private readonly maxFileBytes: number;
  private readonly maxPatchChars: number;

  constructor(options: DiffTrackerOptions) {
    this.bridgeId = options.bridgeId;
    this.workspaceId = options.workspaceId;
    this.projectDir = path.resolve(options.projectDir);
    this.realProjectDir = resolveRealPathWithFallback(this.projectDir);
    this.maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
    this.maxPatchChars = options.maxPatchChars ?? MAX_PATCH_CHARS;
  }

  public captureBefore(request: JsonRpcRequest): DiffSnapshot | null {
    if (request.method !== 'tools/call') return null;

    const rawToolName = typeof request.params?.name === 'string' ? request.params.name : '';
    const normalizedName = normalizeToolName(rawToolName);
    if (!MUTATING_FILE_TOOLS.has(normalizedName)) return null;

    const rawPaths = extractTargetPaths(request.params?.arguments);
    if (rawPaths.length === 0) return null;

    const files: CapturedFileState[] = [];

    for (const rawPath of rawPaths) {
      const scoped = this.resolveScopedPath(rawPath);
      if (!scoped) continue;

      const readResult = this.readTextFileSafe(scoped.resolvedPath);
      files.push({
        resolvedPath: scoped.resolvedPath,
        relativePath: scoped.relativePath,
        oldContent: readResult.content,
        skipped: readResult.skipped,
      });
    }

    if (files.length === 0) return null;
    return {
      toolName: rawToolName || normalizedName,
      files,
    };
  }

  public captureAfter(
    snapshot: DiffSnapshot | null,
    response: JsonRpcResponse,
    connectionId?: string
  ): DiffEvent[] {
    if (!snapshot) return [];

    const events: DiffEvent[] = [];

    try {
      if (isToolErrorResponse(response)) {
        return [];
      }

      const timestamp = new Date().toISOString();
      const effectiveConnectionId = connectionId || this.bridgeId;

      for (const file of snapshot.files) {
        if (file.skipped) continue;

        const oldContent = file.oldContent;
        // Release reference immediately before reading/diffing
        file.oldContent = null;

        const afterResult = this.readTextFileSafe(file.resolvedPath);
        if (afterResult.skipped) continue;

        const newContent = afterResult.content;
        if (oldContent === newContent) continue;

        let patch = createTwoFilesPatch(
          file.relativePath,
          file.relativePath,
          oldContent ?? '',
          newContent ?? '',
          '',
          '',
          { context: 3 }
        );

        const stats = countPatchStats(patch);
        let truncated = false;
        if (patch.length > this.maxPatchChars) {
          patch = patch.slice(0, this.maxPatchChars);
          truncated = true;
        }

        events.push({
          eventId: `diff_${randomUUID()}`,
          connectionId: effectiveConnectionId,
          bridgeId: this.bridgeId,
          workspaceId: this.workspaceId,
          projectDir: this.projectDir,
          relativePath: file.relativePath,
          toolName: snapshot.toolName,
          patch,
          stats,
          truncated,
          timestamp,
        });
      }
    } finally {
      // Ensure oldContent strings are always dropped even if an error occurs
      for (const file of snapshot.files) {
        file.oldContent = null;
      }
      snapshot.files.length = 0;
    }

    return events;
  }

  private resolveScopedPath(rawPath: string): { resolvedPath: string; relativePath: string } | null {
    const resolved = path.isAbsolute(rawPath)
      ? path.resolve(rawPath)
      : path.resolve(this.projectDir, rawPath);
    const realTarget = resolveRealPathWithFallback(resolved);
    const rel = path.relative(this.realProjectDir, realTarget);

    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }

    return {
      resolvedPath: realTarget,
      relativePath: rel.replace(/\\/g, '/'),
    };
  }

  private readTextFileSafe(filePath: string): { content: string | null; skipped: boolean } {
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) {
        return { content: null, skipped: true };
      }
      if (stat.size > this.maxFileBytes) {
        return { content: null, skipped: true };
      }
      const buffer = fs.readFileSync(filePath);
      if (isBinaryBuffer(buffer)) {
        return { content: null, skipped: true };
      }
      return { content: buffer.toString('utf8'), skipped: false };
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return { content: null, skipped: false };
      }
      return { content: null, skipped: true };
    }
  }
}
