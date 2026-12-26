import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { buildFolderContext, confirmProjectDir } from './folder-context';

export interface GatewayBridgeInfo {
  connectionId?: string;
  bridgeId?: string;
  workspaceId?: string;
  projectDir?: string;
  projectContext?: string;
  clientName?: string;
  tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
}

export interface GatewayBridgesResponse {
  count?: number;
  bridges?: GatewayBridgeInfo[];
  aggregatedTools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
}

interface DesktopBridgeProfile {
  id?: string;
  name?: string;
  projectDir?: string;
  workspaceId?: string;
  bridgeId?: string;
  enabled?: boolean;
}

const DEFAULT_MAX_CONTEXT_CHARS = 2500;
const GATEWAY_TIMEOUT_MS = 700;

function fetchJson<T>(url: string, timeoutMs = GATEWAY_TIMEOUT_MS): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const req = http.get(url, (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              resolve(JSON.parse(raw) as T);
              return;
            }
          } catch {
            // ignore parse errors
          }
          resolve(null);
        });
      });
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

function readLocalProjectDocs(projectDir: string, maxChars = 1500): string {
  const candidates = ['AGENTS.md', 'CLAUDE.md', 'README.md'];
  const chunks: string[] = [];
  let remaining = maxChars;

  for (const filename of candidates) {
    if (remaining <= 100) break;
    const filePath = path.join(projectDir, filename);
    try {
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) continue;
      const content = fs.readFileSync(filePath, 'utf8').trim();
      if (!content) continue;
      const budget = Math.min(remaining - filename.length - 10, 900);
      if (budget <= 40) continue;
      const excerpt =
        content.length > budget ? `${content.slice(0, budget).trimEnd()}\n...[truncated]` : content;
      const block = `[${filename}]\n${excerpt}`;
      chunks.push(block);
      remaining -= block.length + 2;
    } catch {
      // ignore unreadable docs
    }
  }

  return chunks.join('\n\n');
}

export function readDesktopConfigBridges(): GatewayBridgeInfo[] {
  try {
    const configPath = path.join(os.homedir(), '.browcall', 'desktop-config.json');
    if (!fs.existsSync(configPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      bridges?: DesktopBridgeProfile[];
    };
    if (!Array.isArray(parsed?.bridges)) return [];
    return parsed.bridges
      .filter((b) => b && b.enabled !== false && b.projectDir)
      .map((b) => ({
        bridgeId: b.bridgeId || b.id,
        workspaceId: b.workspaceId,
        projectDir: b.projectDir,
        clientName: b.name,
      }));
  } catch {
    return [];
  }
}

function formatBridgeSection(bridge: GatewayBridgeInfo): string {
  const lines: string[] = [];
  const label = bridge.workspaceId || bridge.bridgeId || bridge.clientName || 'default';
  lines.push(`- Workspace: ${label}${bridge.bridgeId && bridge.bridgeId !== label ? ` (bridge: ${bridge.bridgeId})` : ''}`);
  if (bridge.projectDir) {
    lines.push(`  Project Directory: ${bridge.projectDir}`);
  }
  if (Array.isArray(bridge.tools) && bridge.tools.length > 0) {
    const toolNames = bridge.tools
      .slice(0, 20)
      .map((t) => t.name)
      .filter(Boolean);
    const suffix = bridge.tools.length > 20 ? ` (+${bridge.tools.length - 20} more)` : '';
    if (toolNames.length > 0) {
      lines.push(`  MCP Tools: ${toolNames.join(', ')}${suffix}`);
    }
  }
  const docContext =
    bridge.projectContext?.trim() ||
    (bridge.projectDir ? readLocalProjectDocs(bridge.projectDir) : '');
  if (docContext) {
    lines.push(`  Project Notes:\n${docContext}`);
  }
  return lines.join('\n');
}

export function getGatewayHttpBaseUrl(): string {
  return (
    process.env.GATEWAY_HTTP_URL ||
    `http://localhost:${process.env.GATEWAY_HTTP_PORT || 8767}`
  ).replace(/\/+$/, '');
}

export async function fetchGatewayBridges(workspaceId?: string): Promise<GatewayBridgesResponse | null> {
  const baseUrl = getGatewayHttpBaseUrl();
  const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
  return fetchJson<GatewayBridgesResponse>(`${baseUrl}/bridges${query}`);
}

/**
 * Fetches active bridge/workspace metadata from mcp-gateway (falling back to
 * ~/.browcall/desktop-config.json) and formats a concise project context block
 * for the browser tab's first API turn.
 */
export async function buildActiveProjectContext(
  maxChars = DEFAULT_MAX_CONTEXT_CHARS,
  workspaceId?: string,
  excludeWorkspaceIds?: string[],
  confirmedProjectDir?: string
): Promise<string> {
  const gatewayData = await fetchGatewayBridges(workspaceId);

  let bridges: GatewayBridgeInfo[] = Array.isArray(gatewayData?.bridges)
    ? gatewayData.bridges
    : [];

  if (workspaceId) {
    bridges = bridges.filter((b) => b.workspaceId === workspaceId);
  } else if (excludeWorkspaceIds && excludeWorkspaceIds.length > 0) {
    const excluded = new Set(excludeWorkspaceIds);
    bridges = bridges.filter((b) => !b.workspaceId || !excluded.has(b.workspaceId));
  }

  if (bridges.length === 0) {
    const configBridges = readDesktopConfigBridges();
    if (workspaceId) {
      bridges = configBridges.filter((b) => b.workspaceId === workspaceId);
    } else if (excludeWorkspaceIds && excludeWorkspaceIds.length > 0) {
      const excluded = new Set(excludeWorkspaceIds);
      bridges = configBridges.filter((b) => !b.workspaceId || !excluded.has(b.workspaceId));
    } else {
      bridges = configBridges;
    }
  }

  if (bridges.length === 0) {
    const validDir = confirmProjectDir(confirmedProjectDir);
    if (!validDir) {
      return '';
    }
    const label = workspaceId || path.basename(validDir);
    const header = `[Project Context — Workspace: ${label}]`;
    const budget = Math.max(200, maxChars - header.length - validDir.length - 64);
    const folderNotes = buildFolderContext(validDir, budget);
    const lines = [
      header,
      `- Workspace: ${label}`,
      `  Project Directory: ${validDir}`,
      ...(folderNotes ? [`  Project Notes:\n${folderNotes}`] : []),
    ];
    return lines.join('\n');
  }

  const header = workspaceId
    ? `[Project Context — Workspace: ${workspaceId}]`
    : '[Project Context — Active Local Bridges]';
  const sections = [header];
  let totalLen = header.length;

  for (const bridge of bridges) {
    const formatted = formatBridgeSection(bridge);
    if (!formatted) continue;
    if (totalLen + formatted.length + 2 > maxChars) {
      const remaining = maxChars - totalLen - 20;
      if (remaining > 120) {
        sections.push(`${formatted.slice(0, remaining).trimEnd()}\n...[truncated]`);
      }
      break;
    }
    sections.push(formatted);
    totalLen += formatted.length + 2;
  }

  if (sections.length === 1) {
    return '';
  }

  return sections.join('\n\n');
}
