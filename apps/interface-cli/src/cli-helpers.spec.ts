import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildMcpConfigObject,
  parseCliArgs,
  resolveUserPath,
  sanitizeWorkspaceId,
} from './cli-helpers';

describe('interface-cli helpers', () => {
  it('expands ~ paths cleanly in resolveUserPath, parseCliArgs, and buildMcpConfigObject', () => {
    const home = os.homedir();
    expect(resolveUserPath('~/Documents/Project/aha-nail')).toBe(
      path.join(home, 'Documents/Project/aha-nail')
    );
    const parsed = parseCliArgs([
      'generate-config',
      '--project-dir',
      '~/Documents/Project/aha-nail',
      '--config',
      '~/Documents/Project/aha-nail/mcp-config.json',
    ]);
    expect(parsed.targetProjectDir).toBe(path.join(home, 'Documents/Project/aha-nail'));
    expect(parsed.explicitConfigPath).toBe(
      path.join(home, 'Documents/Project/aha-nail/mcp-config.json')
    );

    const cfg = buildMcpConfigObject(null, '~/Documents/Project/aha-nail');
    expect(cfg.workspaceId).toBe('aha_nail');
    expect(cfg.mcpServers.filesystem.args[3]).toBe(
      path.join(home, 'Documents/Project/aha-nail')
    );
  });

  it('auto-resolves ~/desktop and case-mismatched existing subdirectories to actual disk casing', () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'browcall-home-'));
    try {
      const desktopDir = path.join(tempHome, 'Desktop');
      const projectDir = path.join(desktopDir, 'MyProject');
      fs.mkdirSync(projectDir, { recursive: true });

      expect(resolveUserPath('~/desktop', tempHome)).toBe(desktopDir);
      expect(resolveUserPath('~/desktop/', tempHome)).toBe(desktopDir);
      expect(resolveUserPath('"$HOME/desktop/myproject"', tempHome)).toBe(projectDir);
      expect(resolveUserPath('${HOME}/desktop/new-app', tempHome)).toBe(
        path.join(desktopDir, 'new-app')
      );

      const parsedPositional = parseCliArgs(['start', '~/desktop'], tempHome, tempHome);
      expect(parsedPositional.hasExplicitTargetPath).toBe(true);
      expect(parsedPositional.unknownArgs).toEqual([]);
      expect(parsedPositional.targetProjectDir).toBe(desktopDir);
      expect(parsedPositional.options['PROJECT_DIR']).toBe(desktopDir);
    } finally {
      fs.rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it('accepts positional paths, --flag=value syntax, short aliases, and env-file paths', () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'browcall-cli-'));
    try {
      const desktopDir = path.join(tempHome, 'Desktop');
      fs.mkdirSync(desktopDir, { recursive: true });
      const envFile = path.join(desktopDir, '.env');
      fs.writeFileSync(envFile, 'PROJECT_DIR=~/desktop\nWS_PORT=9876\n', 'utf8');

      const barePath = parseCliArgs(['~/desktop'], tempHome, tempHome);
      expect(barePath.hasExplicitTargetPath).toBe(true);
      expect(barePath.unknownArgs).toEqual([]);
      expect(barePath.targetProjectDir).toBe(desktopDir);

      const equalsSyntax = parseCliArgs(
        ['start', '--project-dir=~/desktop', '--port-ws=9111'],
        tempHome,
        tempHome
      );
      expect(equalsSyntax.targetProjectDir).toBe(desktopDir);
      expect(equalsSyntax.options['WS_PORT']).toBe('9111');

      const shortAlias = parseCliArgs(['generate-config', '-p', '~/desktop'], tempHome, tempHome);
      expect(shortAlias.command).toBe('generate-config');
      expect(shortAlias.targetProjectDir).toBe(desktopDir);

      const configDir = parseCliArgs(['start', '--config=~/desktop'], tempHome, tempHome);
      expect(configDir.explicitConfigPath).toBe(path.join(desktopDir, 'mcp-config.json'));
      expect(configDir.targetProjectDir).toBe(desktopDir);

      const configFileOnly = parseCliArgs(
        ['start', '~/desktop/custom-mcp.json'],
        tempHome,
        tempHome
      );
      expect(configFileOnly.explicitConfigPath).toBe(path.join(desktopDir, 'custom-mcp.json'));
      expect(configFileOnly.targetProjectDir).toBe(desktopDir);

      const withEnvFile = parseCliArgs(
        ['start', '--env-file=~/desktop/.env'],
        tempHome,
        tempHome
      );
      expect(withEnvFile.targetProjectDir).toBe(desktopDir);
      expect(withEnvFile.options['WS_PORT']).toBe('9876');

      const invalidCmd = parseCliArgs(['nonexistentcmd'], tempHome, tempHome);
      expect(invalidCmd.hasExplicitTargetPath).toBe(false);
      expect(invalidCmd.unknownArgs).toEqual(['nonexistentcmd']);
    } finally {
      fs.rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it('sanitizes folder names into snake_case workspace ids', () => {
    expect(sanitizeWorkspaceId('/Users/test/My-Awesome App!')).toBe('my_awesome_app');
    expect(sanitizeWorkspaceId('/Users/test/___')).toBe('local_bridge');
  });

  it('parses single-service daemon flags and bridge overrides', () => {
    const parsed = parseCliArgs([
      'start',
      '--bridge',
      '--no-kill-others',
      '--no-ngrok',
      '--project-dir',
      '/tmp/proj-a',
      '--config',
      '/tmp/proj-a/custom-mcp.json',
      '--workspace-id',
      'ws_custom',
      '--bridge-id',
      'br_custom',
      '--gateway-url',
      'ws://localhost:9999',
    ]);

    expect(parsed.command).toBe('start');
    expect(parsed.requestedServices).toEqual(['local-mcp-bridge']);
    expect(parsed.noKillOthers).toBe(true);
    expect(parsed.options['NGROK']).toBe('false');
    expect(parsed.explicitConfigPath).toBe(path.resolve('/tmp/proj-a/custom-mcp.json'));
    expect(parsed.options['WORKSPACE_ID']).toBe('ws_custom');
    expect(parsed.options['BRIDGE_ID']).toBe('br_custom');
    expect(parsed.options['GATEWAY_URL']).toBe('ws://localhost:9999');
  });

  it('parses status --json without triggering supervisor flags', () => {
    const parsed = parseCliArgs(['status', '--json', '--port-api', '9001']);
    expect(parsed.showStatus).toBe(true);
    expect(parsed.jsonOutput).toBe(true);
    expect(parsed.options['PORT']).toBe('9001');
  });

  it('builds mcp-config.json with workspace and gateway overrides', () => {
    const sample = JSON.stringify({
      gatewayUrl: 'ws://localhost:8768',
      workspaceId: 'example',
      bridgeId: 'example',
      clientName: 'example',
      mcpServers: {
        filesystem: {
          command: 'npm',
          args: ['exec', '--yes', '@modelcontextprotocol/server-filesystem', '/old/path'],
        },
      },
    });

    const result = buildMcpConfigObject(sample, '/tmp/demo-repo', '9768', {
      workspaceId: 'demo_ws',
      bridgeId: 'demo_br',
      gatewayUrl: 'ws://127.0.0.1:9768',
    });

    expect(result.gatewayUrl).toBe('ws://127.0.0.1:9768');
    expect(result.workspaceId).toBe('demo_ws');
    expect(result.bridgeId).toBe('demo_br');
    expect(result.mcpServers.filesystem.args[3]).toBe(path.resolve('/tmp/demo-repo'));
  });
});
