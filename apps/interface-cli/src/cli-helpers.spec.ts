import * as path from 'path';
import { buildMcpConfigObject, parseCliArgs, sanitizeWorkspaceId } from './cli-helpers';

describe('interface-cli helpers', () => {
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
