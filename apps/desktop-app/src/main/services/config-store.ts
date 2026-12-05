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

      return {
        cliPathOverride: parsed.cliPathOverride || undefined,
        nodePathOverride: parsed.nodePathOverride || undefined,
        api: {
          ...defaults.api,
          ...(parsed.api || {}),
        },
        gateway: {
          ...defaults.gateway,
          ...(parsed.gateway || {}),
        },
        bridges: Array.isArray(parsed.bridges) ? parsed.bridges : [],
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

  public upsertBridge(bridge: BridgeProfile): DesktopConfig {
    const config = this.load();
    const normalizedId = bridge.id.trim() || sanitizeWorkspaceId(bridge.projectDir);
    const entry: BridgeProfile = {
      ...bridge,
      id: normalizedId,
      projectDir: path.resolve(bridge.projectDir),
      configPath: bridge.configPath
        ? path.resolve(bridge.configPath)
        : path.join(path.resolve(bridge.projectDir), 'mcp-config.json'),
      workspaceId: bridge.workspaceId.trim() || sanitizeWorkspaceId(bridge.projectDir),
      bridgeId: bridge.bridgeId.trim() || bridge.workspaceId.trim() || sanitizeWorkspaceId(bridge.projectDir),
      clientName: bridge.clientName.trim() || `${bridge.workspaceId || normalizedId} Bridge`,
      gatewayUrl: bridge.gatewayUrl.trim() || `ws://localhost:${config.gateway.wsPort}`,
    };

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
    const resolved = path.resolve(configPath);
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
    const resolved = path.resolve(configPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, JSON.stringify(parsed, null, 2), 'utf8');
  }
}
