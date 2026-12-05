import * as fs from 'fs';
import * as path from 'path';

export interface ParsedCliArgs {
  command: string;
  options: Record<string, string>;
  requestedServices: string[];
  shouldGenerateConfig: boolean;
  targetProjectDir: string;
  explicitConfigPath?: string;
  noKillOthers: boolean;
  jsonOutput: boolean;
  showHelp: boolean;
  showStatus: boolean;
  interactive: boolean;
}

export const KNOWN_SERVICES = ['gpt-auto-api', 'mcp-gateway', 'local-mcp-bridge'] as const;

export function sanitizeWorkspaceId(folderPath: string): string {
  const folderName = path.basename(path.resolve(folderPath));
  const sanitized = folderName
    .toLowerCase()
    .replace(/[^a-zA-Z0-9]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return sanitized || 'local_bridge';
}

export function loadEnvFile(envFilePath: string): Record<string, string> {
  const env: Record<string, string> = {};
  if (!fs.existsSync(envFilePath)) return env;

  try {
    const content = fs.readFileSync(envFilePath, 'utf8');
    const lines = content.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const key = trimmed.substring(0, eqIdx).trim();
        let val = trimmed.substring(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.substring(1, val.length - 1);
        }
        env[key] = val;
      }
    }
  } catch {
    // ignore malformed env file
  }
  return env;
}

export function parseCliArgs(args: string[], cwd = process.cwd()): ParsedCliArgs {
  const command = (args[0] || '').toLowerCase();
  const options: Record<string, string> = {
    NGROK: 'true',
  };
  const requestedServices: string[] = [];
  let shouldGenerateConfig = false;
  let targetProjectDir = cwd;
  let explicitConfigPath: string | undefined;
  let noKillOthers = false;
  let jsonOutput = false;
  let showHelp = false;
  let showStatus = false;
  let interactive = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h' || (i === 0 && command === 'help')) {
      showHelp = true;
    } else if (i === 0 && arg === 'status') {
      showStatus = true;
    } else if (arg === 'interactive' || arg === '--interactive') {
      interactive = true;
    } else if (arg === 'generate-config' || arg === '--generate-config') {
      shouldGenerateConfig = true;
    } else if (arg === '--all') {
      requestedServices.push(...KNOWN_SERVICES);
    } else if (arg === '--api') {
      requestedServices.push('gpt-auto-api');
    } else if (arg === '--gateway') {
      requestedServices.push('mcp-gateway');
    } else if (arg === '--bridge') {
      requestedServices.push('local-mcp-bridge');
    } else if (arg === '--no-kill-others' || arg === '--daemon-child') {
      noKillOthers = true;
    } else if (arg === '--json') {
      jsonOutput = true;
    } else if (arg === '--project-dir' && i + 1 < args.length) {
      targetProjectDir = args[++i];
      options['PROJECT_DIR'] = targetProjectDir;
    } else if (arg === '--config' && i + 1 < args.length) {
      explicitConfigPath = path.resolve(args[++i]);
      options['BRIDGE_CONFIG_PATH'] = explicitConfigPath;
    } else if (arg === '--workspace-id' && i + 1 < args.length) {
      options['WORKSPACE_ID'] = args[++i];
    } else if (arg === '--bridge-id' && i + 1 < args.length) {
      options['BRIDGE_ID'] = args[++i];
    } else if (arg === '--client-name' && i + 1 < args.length) {
      options['CLIENT_NAME'] = args[++i];
    } else if (arg === '--gateway-url' && i + 1 < args.length) {
      options['GATEWAY_URL'] = args[++i];
    } else if (arg === '--port-api' && i + 1 < args.length) {
      options['PORT'] = args[++i];
    } else if ((arg === '--port-api-ws' || arg === '--port-ws-api') && i + 1 < args.length) {
      options['WS_PORT_API'] = args[++i];
    } else if (arg === '--port-gateway' && i + 1 < args.length) {
      options['PORT_GATEWAY'] = args[++i];
    } else if (arg === '--port-ws' && i + 1 < args.length) {
      options['WS_PORT'] = args[++i];
    } else if (arg === '--ngrok') {
      options['NGROK'] = 'true';
    } else if (arg === '--no-ngrok') {
      options['NGROK'] = 'false';
    } else if (arg === '--ngrok-authtoken' && i + 1 < args.length) {
      options['NGROK'] = 'true';
      options['NGROK_AUTHTOKEN'] = args[++i];
    } else if (arg === '--env-file' && i + 1 < args.length) {
      const fileEnv = loadEnvFile(args[++i]);
      Object.assign(options, fileEnv);
    } else if ((KNOWN_SERVICES as readonly string[]).includes(arg)) {
      requestedServices.push(arg);
    }
  }

  return {
    command,
    options,
    requestedServices,
    shouldGenerateConfig,
    targetProjectDir,
    explicitConfigPath,
    noKillOthers,
    jsonOutput,
    showHelp,
    showStatus,
    interactive,
  };
}

export interface BridgeConfigOverrides {
  workspaceId?: string;
  bridgeId?: string;
  clientName?: string;
  gatewayUrl?: string;
}

export function buildMcpConfigObject(
  templateRaw: string | null,
  projectDir: string,
  wsPort = '8768',
  overrides: BridgeConfigOverrides = {}
): Record<string, any> {
  const resolvedProjectDir = path.resolve(projectDir);
  const projectWorkspaceId = overrides.workspaceId || sanitizeWorkspaceId(resolvedProjectDir);
  const bridgeId = overrides.bridgeId || projectWorkspaceId;
  const clientName = overrides.clientName || `${projectWorkspaceId} Bridge`;
  const gatewayUrl = overrides.gatewayUrl || `ws://localhost:${wsPort}`;

  let configData: any = null;
  if (templateRaw) {
    try {
      configData = JSON.parse(templateRaw);
    } catch {
      configData = null;
    }
  }

  if (!configData) {
    return {
      gatewayUrl,
      workspaceId: projectWorkspaceId,
      bridgeId,
      clientName,
      mcpServers: {
        filesystem: {
          command: 'npm',
          args: ['exec', '--yes', '@modelcontextprotocol/server-filesystem', resolvedProjectDir],
        },
      },
    };
  }

  configData.gatewayUrl = gatewayUrl;
  configData.workspaceId = projectWorkspaceId;
  configData.bridgeId = bridgeId;
  configData.clientName = clientName;

  if (configData.mcpServers?.filesystem && Array.isArray(configData.mcpServers.filesystem.args)) {
    const args = configData.mcpServers.filesystem.args;
    const fsPkgIdx = args.indexOf('@modelcontextprotocol/server-filesystem');
    if (fsPkgIdx !== -1 && fsPkgIdx + 1 < args.length) {
      args[fsPkgIdx + 1] = resolvedProjectDir;
    } else if (args.length > 0) {
      args[args.length - 1] = resolvedProjectDir;
    }
  }

  if (configData.mcpServers) {
    for (const [srvName, srvConfig] of Object.entries(configData.mcpServers)) {
      if (srvName === 'filesystem') continue;
      const cfg = srvConfig as any;
      if (cfg?.command === 'node' && Array.isArray(cfg.args) && cfg.args.length > 0) {
        const scriptPath = cfg.args[0];
        if (path.isAbsolute(scriptPath) && !fs.existsSync(scriptPath)) {
          delete configData.mcpServers[srvName];
        }
      }
    }
  }

  return configData;
}
