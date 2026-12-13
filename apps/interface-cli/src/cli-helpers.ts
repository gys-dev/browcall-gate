import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface ParsedCliArgs {
  command: string;
  options: Record<string, string>;
  requestedServices: string[];
  shouldGenerateConfig: boolean;
  targetProjectDir: string;
  explicitConfigPath?: string;
  hasExplicitTargetPath: boolean;
  unknownArgs: string[];
  noKillOthers: boolean;
  jsonOutput: boolean;
  showHelp: boolean;
  showStatus: boolean;
  interactive: boolean;
}

export const KNOWN_SERVICES = ['gpt-auto-api', 'mcp-gateway', 'local-mcp-bridge'] as const;

const KNOWN_COMMANDS = new Set([
  'start',
  'status',
  'interactive',
  'generate-config',
  'kill',
  'stop',
  'kill-previous',
  'help',
]);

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
  if (!rel) {
    return resolvedPath;
  }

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

function isLikelyJsonFilePath(resolvedPath: string): boolean {
  if (resolvedPath.toLowerCase().endsWith('.json')) {
    return true;
  }
  try {
    return fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile();
  } catch {
    return false;
  }
}

function isLikelyPathArg(rawArg: string, homeDir: string, cwd: string): boolean {
  const unquoted = stripOuterQuotes(rawArg);
  if (!unquoted) return false;

  if (
    unquoted === '.' ||
    unquoted === '..' ||
    unquoted === '~' ||
    unquoted === '$HOME' ||
    unquoted === '${HOME}' ||
    unquoted.startsWith('~/') ||
    unquoted.startsWith('~\\') ||
    unquoted.startsWith('./') ||
    unquoted.startsWith('../') ||
    unquoted.startsWith('.\\') ||
    unquoted.startsWith('..\\') ||
    unquoted.startsWith('/') ||
    unquoted.startsWith('\\') ||
    unquoted.startsWith('$HOME/') ||
    unquoted.startsWith('$HOME\\') ||
    unquoted.startsWith('${HOME}/') ||
    unquoted.startsWith('${HOME}\\') ||
    /^[a-zA-Z]:[/\\]/.test(unquoted) ||
    unquoted.toLowerCase().endsWith('.json')
  ) {
    return true;
  }

  try {
    return fs.existsSync(resolveUserPath(unquoted, homeDir, cwd));
  } catch {
    return false;
  }
}

export function sanitizeWorkspaceId(folderPath: string): string {
  const folderName = path.basename(resolveUserPath(folderPath));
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

export function parseCliArgs(
  args: string[],
  cwd = process.cwd(),
  homeDir = os.homedir()
): ParsedCliArgs {
  const command = (args[0] || '').toLowerCase();
  const options: Record<string, string> = {
    NGROK: 'true',
  };
  const requestedServices: string[] = [];
  const unknownArgs: string[] = [];
  let shouldGenerateConfig = false;
  let targetProjectDir = cwd;
  let explicitConfigPath: string | undefined;
  let explicitProjectDirSet = false;
  let explicitConfigSet = false;
  let hasExplicitTargetPath = false;
  let noKillOthers = false;
  let jsonOutput = false;
  let showHelp = false;
  let showStatus = false;
  let interactive = false;

  const applyProjectDirOrFile = (rawPath: string) => {
    const resolved = resolveUserPath(rawPath, homeDir, cwd);
    hasExplicitTargetPath = true;
    if (isLikelyJsonFilePath(resolved)) {
      explicitConfigPath = resolved;
      explicitConfigSet = true;
      options['BRIDGE_CONFIG_PATH'] = explicitConfigPath;
      if (!explicitProjectDirSet) {
        targetProjectDir = path.dirname(resolved);
        options['PROJECT_DIR'] = targetProjectDir;
      }
      return;
    }

    targetProjectDir = resolved;
    explicitProjectDirSet = true;
    options['PROJECT_DIR'] = targetProjectDir;
  };

  const applyConfigPath = (rawPath: string) => {
    const resolved = resolveUserPath(rawPath, homeDir, cwd);
    hasExplicitTargetPath = true;
    let configTarget = resolved;
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        configTarget = path.join(resolved, 'mcp-config.json');
      }
    } catch {
      // keep resolved path
    }

    explicitConfigPath = configTarget;
    explicitConfigSet = true;
    options['BRIDGE_CONFIG_PATH'] = explicitConfigPath;
    if (!explicitProjectDirSet) {
      targetProjectDir = path.dirname(configTarget);
      options['PROJECT_DIR'] = targetProjectDir;
    }
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eqIdx = arg.startsWith('-') ? arg.indexOf('=') : -1;
    const flag = eqIdx > 0 ? arg.slice(0, eqIdx) : arg;
    const inlineValue = eqIdx > 0 ? arg.slice(eqIdx + 1) : undefined;

    const readValue = (): string | null => {
      if (inlineValue !== undefined) return inlineValue;
      if (i + 1 < args.length) return args[++i];
      return null;
    };

    if (flag === '--help' || flag === '-h' || (i === 0 && command === 'help')) {
      showHelp = true;
    } else if (i === 0 && flag === 'status') {
      showStatus = true;
    } else if (flag === 'interactive' || flag === '--interactive') {
      interactive = true;
    } else if (flag === 'generate-config' || flag === '--generate-config') {
      shouldGenerateConfig = true;
    } else if (flag === '--all') {
      requestedServices.push(...KNOWN_SERVICES);
    } else if (flag === '--api') {
      requestedServices.push('gpt-auto-api');
    } else if (flag === '--gateway') {
      requestedServices.push('mcp-gateway');
    } else if (flag === '--bridge') {
      requestedServices.push('local-mcp-bridge');
    } else if (flag === '--no-kill-others' || flag === '--daemon-child') {
      noKillOthers = true;
    } else if (flag === '--json') {
      jsonOutput = true;
    } else if (
      flag === '--project-dir' ||
      flag === '--dir' ||
      flag === '--path' ||
      flag === '-p'
    ) {
      const val = readValue();
      if (val !== null) {
        applyProjectDirOrFile(val);
      }
    } else if (flag === '--config' || flag === '-c') {
      const val = readValue();
      if (val !== null) {
        applyConfigPath(val);
      }
    } else if (flag === '--workspace-id') {
      const val = readValue();
      if (val !== null) options['WORKSPACE_ID'] = val;
    } else if (flag === '--bridge-id') {
      const val = readValue();
      if (val !== null) options['BRIDGE_ID'] = val;
    } else if (flag === '--client-name') {
      const val = readValue();
      if (val !== null) options['CLIENT_NAME'] = val;
    } else if (flag === '--gateway-url') {
      const val = readValue();
      if (val !== null) options['GATEWAY_URL'] = val;
    } else if (flag === '--port-api') {
      const val = readValue();
      if (val !== null) options['PORT'] = val;
    } else if (flag === '--port-api-ws' || flag === '--port-ws-api') {
      const val = readValue();
      if (val !== null) options['WS_PORT_API'] = val;
    } else if (flag === '--port-gateway') {
      const val = readValue();
      if (val !== null) options['PORT_GATEWAY'] = val;
    } else if (flag === '--port-ws') {
      const val = readValue();
      if (val !== null) options['WS_PORT'] = val;
    } else if (flag === '--ngrok') {
      options['NGROK'] = 'true';
    } else if (flag === '--no-ngrok') {
      options['NGROK'] = 'false';
    } else if (flag === '--ngrok-authtoken') {
      const val = readValue();
      if (val !== null) {
        options['NGROK'] = 'true';
        options['NGROK_AUTHTOKEN'] = val;
      }
    } else if (flag === '--env-file') {
      const val = readValue();
      if (val !== null) {
        const fileEnv = loadEnvFile(resolveUserPath(val, homeDir, cwd));
        Object.assign(options, fileEnv);
        if (fileEnv['PROJECT_DIR'] && !explicitProjectDirSet) {
          applyProjectDirOrFile(fileEnv['PROJECT_DIR']);
        }
        if (fileEnv['BRIDGE_CONFIG_PATH'] && !explicitConfigSet) {
          applyConfigPath(fileEnv['BRIDGE_CONFIG_PATH']);
        }
      }
    } else if ((KNOWN_SERVICES as readonly string[]).includes(arg)) {
      requestedServices.push(arg);
    } else if (i === 0 && KNOWN_COMMANDS.has(command)) {
      // handled via `command`
    } else if (!arg.startsWith('-')) {
      if (isLikelyPathArg(arg, homeDir, cwd)) {
        applyProjectDirOrFile(arg);
      } else {
        unknownArgs.push(arg);
      }
    }
  }

  return {
    command,
    options,
    requestedServices,
    shouldGenerateConfig,
    targetProjectDir,
    explicitConfigPath,
    hasExplicitTargetPath,
    unknownArgs,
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
  const resolvedProjectDir = resolveUserPath(projectDir);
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
