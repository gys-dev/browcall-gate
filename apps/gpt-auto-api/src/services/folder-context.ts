import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

const IGNORED_TREE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.nx',
  'coverage',
  '.next',
  '.cache',
  'tmp',
]);

const DEFAULT_MAX_CONTEXT_CHARS = 3200;
const FOLDER_CONTEXT_CACHE_TTL_MS = 30_000;

interface CachedFolderContext {
  context: string;
  cachedAt: number;
}

const folderContextCache = new Map<string, CachedFolderContext>();

export function clearFolderContextCache(): void {
  folderContextCache.clear();
}

/**
 * Confirms a candidate project path exists on the local filesystem and is a directory.
 * Returns the resolved path if valid, otherwise undefined.
 */
export function confirmProjectDir(dirPath?: string): string | undefined {
  if (!dirPath || typeof dirPath !== 'string') return undefined;
  const trimmed = dirPath.trim();
  if (!trimmed) return undefined;
  try {
    const resolved = path.resolve(trimmed);
    const stat = fs.statSync(resolved);
    return stat.isDirectory() ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function readGitManifestSection(projectDir: string): string {
  try {
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: projectDir,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const statusRaw = execFileSync('git', ['status', '--short'], {
      cwd: projectDir,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const statusLines = statusRaw
      ? statusRaw.split(/\r?\n/).slice(0, 20)
      : ['(clean working tree)'];
    const suffix =
      statusRaw && statusRaw.split(/\r?\n/).length > 20 ? '\n  ... (more changes)' : '';
    return `[Git]\nBranch: ${branch}\nStatus:\n  ${statusLines.join('\n  ')}${suffix}`;
  } catch {
    return '';
  }
}

function readPackageScriptsSection(projectDir: string): string {
  try {
    const pkgPath = path.join(projectDir, 'package.json');
    if (!fs.existsSync(pkgPath) || !fs.statSync(pkgPath).isFile()) return '';
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      name?: string;
      scripts?: Record<string, string>;
    };
    const scriptKeys = pkg.scripts ? Object.keys(pkg.scripts).slice(0, 20) : [];
    if (!pkg.name && scriptKeys.length === 0) return '';
    const lines = ['[Package]'];
    if (pkg.name) lines.push(`Name: ${pkg.name}`);
    if (scriptKeys.length > 0) lines.push(`Scripts: ${scriptKeys.join(', ')}`);
    return lines.join('\n');
  } catch {
    return '';
  }
}

function buildDirectoryTree(projectDir: string, maxDepth = 2, maxEntries = 40): string {
  const lines: string[] = [];

  const walk = (dir: string, depth: number, prefix: string) => {
    if (lines.length >= maxEntries || depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (lines.length >= maxEntries) break;
      if (IGNORED_TREE_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.knowns') continue;
      const suffix = entry.isDirectory() ? '/' : '';
      lines.push(`${prefix}${entry.name}${suffix}`);
      if (entry.isDirectory() && depth < maxDepth) {
        walk(path.join(dir, entry.name), depth + 1, `${prefix}  `);
      }
    }
  };

  walk(projectDir, 1, '  ');
  if (lines.length === 0) return '';
  return `[Directory Tree]\n${lines.join('\n')}`;
}

/**
 * Generates concise project context directly from a confirmed local folder
 * (git branch/status, package.json scripts, shallow tree, and key docs),
 * mirroring local-mcp-bridge's format so tabs get accurate context even without
 * an active mcp-gateway bridge.
 */
export function buildFolderContext(
  projectDir: string,
  maxChars = DEFAULT_MAX_CONTEXT_CHARS
): string {
  const confirmed = confirmProjectDir(projectDir);
  if (!confirmed) return '';

  const cacheKey = `${confirmed}::${maxChars}`;
  const cached = folderContextCache.get(cacheKey);
  const now = Date.now();
  if (cached && now - cached.cachedAt < FOLDER_CONTEXT_CACHE_TTL_MS) {
    return cached.context;
  }

  const sections: string[] = [];
  let remaining = maxChars;

  const pushSection = (section: string, cap = remaining) => {
    const trimmed = section.trim();
    if (!trimmed || remaining <= 100) return;
    const budget = Math.min(remaining, cap);
    const bounded =
      trimmed.length > budget
        ? `${trimmed.slice(0, Math.max(0, budget - 16)).trimEnd()}\n...[truncated]`
        : trimmed;
    sections.push(bounded);
    remaining -= bounded.length + 2;
  };

  pushSection(readGitManifestSection(confirmed), 700);
  pushSection(readPackageScriptsSection(confirmed), 400);
  pushSection(buildDirectoryTree(confirmed, 2, 40), 800);

  const docCandidates = ['AGENTS.md', 'CLAUDE.md', 'README.md'];
  for (const filename of docCandidates) {
    if (remaining <= 140) break;
    const filePath = path.join(confirmed, filename);
    try {
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) continue;
      const raw = fs.readFileSync(filePath, 'utf8').trim();
      if (!raw) continue;
      const budget = Math.min(remaining - filename.length - 12, 900);
      if (budget <= 50) continue;
      const excerpt =
        raw.length > budget ? `${raw.slice(0, budget).trimEnd()}\n...[truncated]` : raw;
      const block = `[${filename}]\n${excerpt}`;
      sections.push(block);
      remaining -= block.length + 2;
    } catch {
      // ignore unreadable files
    }
  }

  const context = sections.join('\n\n');
  folderContextCache.set(cacheKey, { context, cachedAt: now });
  return context;
}
