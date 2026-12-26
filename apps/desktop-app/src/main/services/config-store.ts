import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BridgeProfile, DesktopConfig } from 'interfaces';

export const BROWCALL_HOME_DIR = path.join(os.homedir(), '.browcall');
export const BROWCALL_CONFIG_PATH = path.join(BROWCALL_HOME_DIR, 'desktop-config.json');
export const BROWCALL_LOGS_DIR = path.join(BROWCALL_HOME_DIR, 'logs');
export const BROWCALL_BIN_DIR = path.join(BROWCALL_HOME_DIR, 'bin');

export function sanitizeWorkspaceId(folderPath: string): string {
  const folderName = path.basename(path.resolve(folderPath));
  const sanitized = folderName
    .toLowerCase()
    .replace(/[^a-zA-Z0-9]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return sanitized || 'local_bridge';
}

function stripOuterQuotes(rawPath: string): string {
  let trimmed = rawPath.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function resolveExistingCasePath(resolvedPath: string): string {
  const parsed = path.parse(resolvedPath);
  const root = parsed.root;
  const rel = resolvedPath.slice(root.length);
  if (!rel) return resolvedPath;

  const segments = rel.split(/[/\\]+/).filter(Boolean);
  let current = root;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    let entries: string[] | null = null;
    try {
      entries = fs.readdirSync(current);
    } catch {
      entries = null;
    }

    if (entries) {
      if (entries.includes(segment)) {
        current = path.join(current, segment);
        continue;
      }

      const lowerSegment = segment.toLowerCase();
      const caseMatches = entries.filter((entry) => entry.toLowerCase() === lowerSegment);
      if (caseMatches.length === 1) {
        current = path.join(current, caseMatches[0]);
        continue;
      }

      return path.join(current, ...segments.slice(i));
    }

    const candidate = path.join(current, segment);
    if (fs.existsSync(candidate)) {
      current = candidate;
      continue;
    }

    return path.join(current, ...segments.slice(i));
  }

  return current;
}

export function resolveUserPath(
  rawPath: string,
  homeDir = os.homedir(),
  cwd = process.cwd()
): string {
  const trimmed = stripOuterQuotes(rawPath);
  let expanded: string;

  if (trimmed === '~' || trimmed === '$HOME' || trimmed === '${HOME}') {
    expanded = path.resolve(homeDir);
  } else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    expanded = path.resolve(homeDir, trimmed.slice(2));
  } else if (trimmed.startsWith('$HOME/') || trimmed.startsWith('$HOME\\')) {
    expanded = path.resolve(homeDir, trimmed.slice(6));
  } else if (trimmed.startsWith('${HOME}/') || trimmed.startsWith('${HOME}\\')) {
    expanded = path.resolve(homeDir, trimmed.slice(8));
  } else {
    expanded = path.resolve(cwd, trimmed);
  }

  return resolveExistingCasePath(expanded);
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function getDefaultConfig(): DesktopConfig {
  return {
    api: {
      httpPort: 8766,
      wsPort: 8765,
      nodeEnv: 'development',
      autoStart: false,
    },
    gateway: {
      httpPort: 8767,
      wsPort: 8768,
      ngrokEnabled: false,
      autoStart: false,
    },
    bridges: [],
    app: {
      launchAtLogin: false,
      minimizeToTray: true,
      startMinimized: false,
    },
  };
}

export function normalizeBridgeProfile(
  bridge: BridgeProfile,
  defaultGatewayWsPort = 8768,
  homeDir = os.homedir()
): BridgeProfile {
  const resolvedProjectDir = resolveUserPath(bridge.projectDir, homeDir);
  const normalizedId = bridge.id.trim() || sanitizeWorkspaceId(resolvedProjectDir);
  return {
    ...bridge,
    id: normalizedId,
    projectDir: resolvedProjectDir,
    configPath: bridge.configPath?.trim()
      ? resolveUserPath(bridge.configPath, homeDir)
      : path.join(resolvedProjectDir, 'mcp-config.json'),
    workspaceId: bridge.workspaceId.trim() || sanitizeWorkspaceId(resolvedProjectDir),
    bridgeId:
      bridge.bridgeId.trim() || bridge.workspaceId.trim() || sanitizeWorkspaceId(resolvedProjectDir),
    clientName: bridge.clientName.trim() || `${bridge.workspaceId || normalizedId} Bridge`,
    gatewayUrl: bridge.gatewayUrl.trim() || `ws://localhost:${defaultGatewayWsPort}`,
  };
}

export class ConfigStore {
  private readonly configPath: string;

  constructor(configPath = BROWCALL_CONFIG_PATH) {
    this.configPath = configPath;
    this.ensureDirectories();
  }

  public ensureDirectories(): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.mkdirSync(BROWCALL_LOGS_DIR, { recursive: true });
    fs.mkdirSync(BROWCALL_BIN_DIR, { recursive: true });
  }

  public load(): DesktopConfig {
    this.ensureDirectories();
    if (!fs.existsSync(this.configPath)) {
      const defaults = getDefaultConfig();
      this.save(defaults);
      return defaults;
    }

    try {
      const raw = fs.readFileSync(this.configPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DesktopConfig>;
      const defaults = getDefaultConfig();

      const gateway = {
        ...defaults.gateway,
        ...(parsed.gateway || {}),
      };
      return {
        cliPathOverride: parsed.cliPathOverride || undefined,
        nodePathOverride: parsed.nodePathOverride || undefined,
        api: {
          ...defaults.api,
          ...(parsed.api || {}),
        },
        gateway,
        bridges: Array.isArray(parsed.bridges)
          ? parsed.bridges.map((b) => normalizeBridgeProfile(b, gateway.wsPort))
          : [],
        app: {
          ...defaults.app,
          ...(parsed.app || {}),
        },
      };
    } catch {
      const defaults = getDefaultConfig();
      return defaults;
    }
  }

  public save(config: DesktopConfig): DesktopConfig {
    this.ensureDirectories();
    if (!isValidPort(config.api.httpPort) || !isValidPort(config.api.wsPort)) {
      throw new Error('GPT Auto API ports must be integers between 1 and 65535');
    }
    if (!isValidPort(config.gateway.httpPort) || !isValidPort(config.gateway.wsPort)) {
      throw new Error('MCP Gateway ports must be integers between 1 and 65535');
    }

    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), 'utf8');
    return config;
  }

  public normalizeBridge(bridge: BridgeProfile, defaultGatewayWsPort = 8768): BridgeProfile {
    return normalizeBridgeProfile(bridge, defaultGatewayWsPort);
  }

  public upsertBridge(bridge: BridgeProfile): DesktopConfig {
    const config = this.load();
    const entry = this.normalizeBridge(bridge, config.gateway.wsPort);

    const existingIdx = config.bridges.findIndex((b) => b.id === entry.id);
    if (existingIdx >= 0) {
      config.bridges[existingIdx] = entry;
    } else {
      config.bridges.push(entry);
    }

    return this.save(config);
  }

  public removeBridge(bridgeId: string): DesktopConfig {
    const config = this.load();
    config.bridges = config.bridges.filter((b) => b.id !== bridgeId);
    return this.save(config);
  }

  public readBridgeMcpConfig(configPath: string): { exists: boolean; content: string } {
    const resolved = resolveUserPath(configPath);
    if (!fs.existsSync(resolved)) {
      return { exists: false, content: '' };
    }
    return {
      exists: true,
      content: fs.readFileSync(resolved, 'utf8'),
    };
  }

  public writeBridgeMcpConfig(configPath: string, rawJson: string): void {
    const parsed = JSON.parse(rawJson);
    const resolved = resolveUserPath(configPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, JSON.stringify(parsed, null, 2), 'utf8');
  }
}
