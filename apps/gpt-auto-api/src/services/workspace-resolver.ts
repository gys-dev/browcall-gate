import * as path from 'path';
import { Request } from 'express';
import {
  fetchGatewayBridges,
  GatewayBridgeInfo,
  readDesktopConfigBridges,
} from './project-context';
import { confirmProjectDir } from './folder-context';

export type WorkspaceResolutionSource =
  | 'path'
  | 'header'
  | 'query'
  | 'cwd_bridge'
  | 'cwd_confirmed'
  | 'cwd_slug'
  | 'none';

export interface ResolvedWorkspaceTarget {
  workspaceId?: string;
  source: WorkspaceResolutionSource;
  detectedCwd?: string;
  projectDir?: string;
  pathConfirmed?: boolean;
}

export interface ResolveWorkspaceOptions {
  req: Pick<Request, 'params' | 'headers' | 'query'>;
  texts?: Array<string | undefined>;
  bridgeProvider?: () => Promise<GatewayBridgeInfo[]>;
}

const BRIDGE_CACHE_TTL_MS = 3000;
let cachedBridges: GatewayBridgeInfo[] = [];
let cachedBridgesAt = 0;

/**
 * Mirrors local-mcp-bridge / interface-cli workspace slug normalization so
 * cwd-derived fallbacks match default bridge workspaceId values.
 */
export function sanitizeWorkspaceId(folderPath: string): string {
  const resolved = path.resolve(folderPath || process.cwd());
  const folderName = path.basename(resolved);
  const sanitized = folderName
    .toLowerCase()
    .replace(/[^a-zA-Z0-9]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return sanitized || 'local_bridge';
}

function readSingleValue(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed || undefined;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) {
        return item.trim();
      }
    }
  }
  return undefined;
}

function cleanExtractedPath(rawPath: string): string | undefined {
  let candidate = rawPath.trim();
  if (!candidate) return undefined;

  if (
    candidate.length >= 2 &&
    ((candidate.startsWith('"') && candidate.endsWith('"')) ||
      (candidate.startsWith("'") && candidate.endsWith("'")) ||
      (candidate.startsWith('`') && candidate.endsWith('`')))
  ) {
    candidate = candidate.slice(1, -1).trim();
  }

  candidate = candidate.replace(/[.,;]+$/, '').trim();
  if (!candidate) return undefined;

  if (!candidate.startsWith('/') && !/^[A-Za-z]:[/\\]/.test(candidate)) {
    return undefined;
  }

  return path.resolve(candidate);
}

/**
 * Extracts a client's working directory from Claude Code / agent init blocks
 * (e.g. `# Environment` -> `Primary working directory:` or `# claudeMd` ->
 * `Contents of <dir>/CLAUDE.md`) before those blocks are stripped.
 */
export function extractWorkingDirectoryFromTexts(texts: Array<string | undefined>): string | undefined {
  const patterns: RegExp[] = [
    /^[ \t-]*Primary working directory:\s*([^\r\n]+)$/im,
    /^[ \t-]*(?:Current working directory|Working directory|Workspace root|Project directory):\s*([^\r\n]+)$/im,
    /\bContents of\s+([^\r\n]+?)[/\\](?:CLAUDE|AGENTS)(?:\.local)?\.md\b/i,
  ];

  for (const rawText of texts) {
    if (!rawText) continue;
    for (const pattern of patterns) {
      const match = rawText.match(pattern);
      if (match?.[1]) {
        const cleaned = cleanExtractedPath(match[1]);
        if (cleaned) return cleaned;
      }
    }
  }

  return undefined;
}

function isSameOrDescendantPath(rootDir: string, targetPath: string): boolean {
  const isCaseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
  const normalizedRoot = isCaseInsensitive ? rootDir.toLowerCase() : rootDir;
  const normalizedTarget = isCaseInsensitive ? targetPath.toLowerCase() : targetPath;

  const rel = path.relative(normalizedRoot, normalizedTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Matches an extracted cwd against active/configured bridges' `projectDir`
 * using exact match first, then longest-prefix ancestor match.
 */
export function matchBridgeByCwd(
  cwd: string,
  bridges: GatewayBridgeInfo[]
): GatewayBridgeInfo | undefined {
  const resolvedCwd = path.resolve(cwd);
  let bestBridge: GatewayBridgeInfo | undefined;
  let bestRootLength = -1;

  for (const bridge of bridges) {
    if (!bridge?.projectDir) continue;
    const wsId = bridge.workspaceId?.trim() || bridge.bridgeId?.trim();
    if (!wsId) continue;

    const bridgeRoot = path.resolve(bridge.projectDir);
    if (!isSameOrDescendantPath(bridgeRoot, resolvedCwd)) continue;

    if (bridgeRoot.length > bestRootLength) {
      bestBridge = bridge;
      bestRootLength = bridgeRoot.length;
    }
  }

  return bestBridge;
}

export function clearWorkspaceResolverCache(): void {
  cachedBridges = [];
  cachedBridgesAt = 0;
}

export async function loadKnownBridges(forceRefresh = false): Promise<GatewayBridgeInfo[]> {
  const now = Date.now();
  if (!forceRefresh && cachedBridges.length > 0 && now - cachedBridgesAt < BRIDGE_CACHE_TTL_MS) {
    return cachedBridges;
  }

  const gatewayData = process.env.JEST_WORKER_ID ? null : await fetchGatewayBridges();
  const liveBridges = Array.isArray(gatewayData?.bridges) ? gatewayData.bridges : [];
  const configBridges = readDesktopConfigBridges();

  const merged: GatewayBridgeInfo[] = [...liveBridges];
  const seen = new Set(
    liveBridges.map((b) => `${b.workspaceId || ''}|${b.projectDir ? path.resolve(b.projectDir) : ''}`)
  );

  for (const cb of configBridges) {
    const key = `${cb.workspaceId || ''}|${cb.projectDir ? path.resolve(cb.projectDir) : ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(cb);
    }
  }

  cachedBridges = merged;
  cachedBridgesAt = now;
  return merged;
}

/**
 * Extracts explicit workspace overrides synchronously from path params,
 * headers, or query params.
 */
export function extractExplicitWorkspaceTarget(
  req: Pick<Request, 'params' | 'headers' | 'query'>
): ResolvedWorkspaceTarget | null {
  const fromPath = readSingleValue(req.params?.workspaceId);
  if (fromPath) {
    return { workspaceId: fromPath, source: 'path' };
  }

  const fromHeader = readSingleValue(req.headers?.['x-workspace-id']);
  if (fromHeader) {
    return { workspaceId: fromHeader, source: 'header' };
  }

  const fromQuery = readSingleValue(req.query?.workspaceId);
  if (fromQuery) {
    return { workspaceId: fromQuery, source: 'query' };
  }

  return null;
}

/**
 * Resolves the target workspace using the hybrid priority chain:
 * 1. Explicit path param (`/w/:workspaceId/...`), header (`x-workspace-id`), or query (`?workspaceId=`)
 * 2. Extracted `cwd` from agent system/message init context matched against bridge `projectDir`
 * 3. Deterministic folder-slug fallback (`sanitizeWorkspaceId(cwd)`)
 */
export async function resolveWorkspaceTarget(
  options: ResolveWorkspaceOptions
): Promise<ResolvedWorkspaceTarget> {
  const detectedCwd = extractWorkingDirectoryFromTexts(options.texts || []);
  const explicit = extractExplicitWorkspaceTarget(options.req);

  const loadBridgesWithRefresh = async (cwd: string) => {
    let bridges = options.bridgeProvider
      ? await options.bridgeProvider()
      : await loadKnownBridges(false);
    let matchedBridge = matchBridgeByCwd(cwd, bridges);

    // If cache didn't match, refresh once in case a bridge connected within the TTL window
    if (!matchedBridge && !options.bridgeProvider) {
      bridges = await loadKnownBridges(true);
      matchedBridge = matchBridgeByCwd(cwd, bridges);
    }
    return matchedBridge;
  };

  if (explicit) {
    if (!detectedCwd) {
      return explicit;
    }
    const matchedBridge = await loadBridgesWithRefresh(detectedCwd);
    const confirmedDir = matchedBridge?.projectDir
      ? path.resolve(matchedBridge.projectDir)
      : confirmProjectDir(detectedCwd);
    return {
      ...explicit,
      detectedCwd,
      ...(confirmedDir ? { projectDir: confirmedDir, pathConfirmed: true } : { pathConfirmed: false }),
    };
  }

  if (!detectedCwd) {
    return { source: 'none' };
  }

  const matchedBridge = await loadBridgesWithRefresh(detectedCwd);
  const matchedWorkspaceId = matchedBridge?.workspaceId?.trim() || matchedBridge?.bridgeId?.trim();
  if (matchedWorkspaceId) {
    return {
      workspaceId: matchedWorkspaceId,
      source: 'cwd_bridge',
      detectedCwd,
      ...(matchedBridge?.projectDir ? { projectDir: path.resolve(matchedBridge.projectDir) } : {}),
      pathConfirmed: true,
    };
  }

  const confirmedDir = confirmProjectDir(detectedCwd);
  if (confirmedDir) {
    return {
      workspaceId: sanitizeWorkspaceId(confirmedDir),
      source: 'cwd_confirmed',
      detectedCwd,
      projectDir: confirmedDir,
      pathConfirmed: true,
    };
  }

  return {
    workspaceId: sanitizeWorkspaceId(detectedCwd),
    source: 'cwd_slug',
    detectedCwd,
    pathConfirmed: false,
  };
}
