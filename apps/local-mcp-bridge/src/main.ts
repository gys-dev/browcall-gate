import fs from 'fs';
import os from 'os';
import path from 'path';
import dotenv from 'dotenv';
import { BridgeConfig } from './types';
import { LocalMcpProcessManager } from './services/mcp-process';
import { GatewayClient } from './services/gateway-client';

dotenv.config();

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

function isHomePrefixedPath(value: string): boolean {
  const trimmed = stripOuterQuotes(value);
  return (
    trimmed === '~' ||
    trimmed === '$HOME' ||
    trimmed === '${HOME}' ||
    trimmed.startsWith('~/') ||
    trimmed.startsWith('~\\') ||
    trimmed.startsWith('$HOME/') ||
    trimmed.startsWith('$HOME\\') ||
    trimmed.startsWith('${HOME}/') ||
    trimmed.startsWith('${HOME}\\')
  );
}

export function buildBridgeProjectContext(projectDir: string, maxChars = 2500): string {
  const docCandidates = ['AGENTS.md', 'CLAUDE.md', 'README.md'];
  const snippets: string[] = [];
  let remaining = maxChars;

  for (const filename of docCandidates) {
    if (remaining <= 120) break;
    const filePath = path.join(projectDir, filename);
    try {
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) continue;
      const raw = fs.readFileSync(filePath, 'utf8').trim();
      if (!raw) continue;
      const budget = Math.min(remaining - filename.length - 12, 1200);
      if (budget <= 50) continue;
      const excerpt = raw.length > budget ? `${raw.slice(0, budget).trimEnd()}\n...[truncated]` : raw;
      const block = `[${filename}]\n${excerpt}`;
      snippets.push(block);
      remaining -= block.length + 2;
    } catch {
      // ignore unreadable files
    }
  }

  return snippets.join('\n\n');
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

export async function startBridge(configPath?: string) {
  const rawConfigPath =
    configPath || process.env.BRIDGE_CONFIG_PATH || path.resolve(process.cwd(), 'mcp-config.json');
  let resolvedConfigPath = resolveUserPath(rawConfigPath);
  try {
    if (fs.existsSync(resolvedConfigPath) && fs.statSync(resolvedConfigPath).isDirectory()) {
      resolvedConfigPath = path.join(resolvedConfigPath, 'mcp-config.json');
    }
  } catch {
    // ignore stat errors
  }

  let config: BridgeConfig;

  if (fs.existsSync(resolvedConfigPath)) {
    console.log(`[Bridge Main] Loading config from ${resolvedConfigPath}`);
    const raw = fs.readFileSync(resolvedConfigPath, 'utf-8');
    config = JSON.parse(raw);
  } else {
    console.log(`[Bridge Main] No config file found at ${resolvedConfigPath}. Using default fallback configuration.`);
    config = {
      gatewayUrl: process.env.GATEWAY_WS_URL || 'ws://localhost:8768',
      bridgeId: process.env.BRIDGE_ID || 'local-mac-bridge',
      clientName: 'Local MCP Bridge (Default)',
      mcpServers: {
        filesystem: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', process.cwd()],
        },
      },
    };
  }

  if (config.mcpServers) {
    for (const [srvName, srvConfig] of Object.entries(config.mcpServers)) {
      if (srvConfig.cwd) {
        srvConfig.cwd = resolveUserPath(srvConfig.cwd);
      }
      if (Array.isArray(srvConfig.args)) {
        const fsPkgIdx = srvConfig.args.indexOf('@modelcontextprotocol/server-filesystem');
        srvConfig.args = srvConfig.args.map((arg, idx) => {
          if (typeof arg !== 'string') return arg;
          if (isHomePrefixedPath(arg)) {
            return resolveUserPath(arg);
          }
          if (srvName === 'filesystem' && fsPkgIdx !== -1 && idx > fsPkgIdx) {
            return resolveUserPath(arg);
          }
          return arg;
        });
      }
    }
  }

  // Derive project directory for workspace & bridge identification
  let projectDir = process.cwd();
  if (config.mcpServers?.filesystem?.args && Array.isArray(config.mcpServers.filesystem.args)) {
    const fsArgs = config.mcpServers.filesystem.args;
    const lastArg = fsArgs[fsArgs.length - 1];
    if (lastArg) {
      const resolvedLastArg = resolveUserPath(lastArg);
      if (path.isAbsolute(resolvedLastArg) && fs.existsSync(resolvedLastArg)) {
        projectDir = resolvedLastArg;
      }
    }
  } else if (fs.existsSync(resolvedConfigPath)) {
    projectDir = path.dirname(resolvedConfigPath);
  }

  const defaultWorkspaceId = sanitizeWorkspaceId(projectDir);
  const resolvedWorkspaceId = process.env.WORKSPACE_ID || config.workspaceId || defaultWorkspaceId;
  const isGenericBridgeId =
    !config.bridgeId || config.bridgeId === 'mac-local-bridge' || config.bridgeId === 'local-mac-bridge';
  const resolvedBridgeId = process.env.BRIDGE_ID || (isGenericBridgeId ? resolvedWorkspaceId : config.bridgeId);

  config.workspaceId = resolvedWorkspaceId;
  config.bridgeId = resolvedBridgeId;
  config.projectDir = config.projectDir || projectDir;
  if (!config.projectContext && config.projectDir) {
    const derivedContext = buildBridgeProjectContext(config.projectDir);
    if (derivedContext) {
      config.projectContext = derivedContext;
    }
  }
  if (!config.clientName || config.clientName === 'Local MCP Bridge (Default)' || config.clientName === 'Local Mac MCP Bridge') {
    config.clientName = `${resolvedWorkspaceId} Bridge`;
  }

  console.log(`[Bridge Main] Initialized with Workspace ID: '${config.workspaceId}', Bridge ID: '${config.bridgeId}'`);

  const processManager = new LocalMcpProcessManager();
  const gatewayClient = new GatewayClient(config, processManager);

  // Initialize local MCP servers
  console.log('[Bridge Main] Initializing local MCP processes...');
  const tools = await processManager.initializeServers(config.mcpServers || {});

  // Connect outbound to Gateway
  gatewayClient.connect(tools);

  // Handle graceful shutdown
  const shutdown = () => {
    console.log('\n[Bridge Main] Shutting down Local MCP Bridge...');
    gatewayClient.disconnect();
    processManager.stopAll();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { processManager, gatewayClient };
}

function runCLI() {
  const args = process.argv.slice(2);

  const getConfigArg = (): string | null => {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if ((arg === '--config' || arg === '-c') && i + 1 < args.length) {
        return args[i + 1];
      }
      if (arg.startsWith('--config=')) {
        return arg.slice('--config='.length);
      }
      if (arg.startsWith('-c=')) {
        return arg.slice('-c='.length);
      }
    }
    const positional = args.find((a) => !a.startsWith('-'));
    return positional || null;
  };

  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
Usage: local-mcp-bridge [options] [config-or-project-path]

Options:
  --config, -c <path>   Path to JSON configuration file or project directory (default: ./mcp-config.json)
  --help, -h            Show this help message
`);
    process.exit(0);
  }

  const configPath = getConfigArg();
  startBridge(configPath ? configPath : undefined).catch((err) => {
    console.error('[Bridge Main] Critical failure during startup:', err);
    process.exit(1);
  });
}

const isMain =
  typeof require !== 'undefined' &&
  (require.main === module ||
    require.main?.filename === __filename ||
    process.argv[1] === __filename ||
    process.argv[1]?.endsWith('main.js') ||
    process.argv[1]?.endsWith('main.ts') ||
    process.argv[1]?.includes('node-with-require-overrides'));

if (isMain) {
  runCLI();
}
