import {
  buildLaunchdPlistXml,
  buildServiceCliArgs,
  buildSystemdUserUnit,
} from './autostart-manager';
import { getDefaultConfig, sanitizeWorkspaceId } from './config-store';

describe('desktop-app autostart & config helpers', () => {
  it('generates valid macOS launchd plist XML with PATH and log files', () => {
    const xml = buildLaunchdPlistXml({
      label: 'com.browcall.mcp-gateway',
      programArgs: ['/opt/homebrew/bin/node', '/app/interface-cli/main.js', 'start', '--gateway', '--no-kill-others'],
      env: { HOME: '/Users/dev', PATH: '/opt/homebrew/bin:/usr/bin:/bin' },
      logPath: '/Users/dev/.browcall/logs/mcp-gateway.log',
      workingDirectory: '/Users/dev',
    });

    expect(xml).toContain('<key>Label</key>');
    expect(xml).toContain('<string>com.browcall.mcp-gateway</string>');
    expect(xml).toContain('<key>RunAtLoad</key>');
    expect(xml).toContain('<true/>');
    expect(xml).toContain('<string>/Users/dev/.browcall/logs/mcp-gateway.log</string>');
  });

  it('generates valid Linux systemd --user service unit', () => {
    const unit = buildSystemdUserUnit({
      description: 'Browcall Service (gpt-auto-api)',
      programArgs: ['/usr/bin/node', '/opt/browcall/interface-cli/main.js', 'start', '--api', '--no-kill-others'],
      env: { HOME: '/home/dev', PATH: '/usr/local/bin:/usr/bin:/bin' },
      logPath: '/home/dev/.browcall/logs/gpt-auto-api.log',
      workingDirectory: '/home/dev',
    });

    expect(unit).toContain('[Unit]');
    expect(unit).toContain('ExecStart=/usr/bin/node /opt/browcall/interface-cli/main.js start --api --no-kill-others');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('StandardOutput=append:/home/dev/.browcall/logs/gpt-auto-api.log');
    expect(unit).toContain('WantedBy=default.target');
  });

  it('builds bridge CLI arguments with explicit config and workspace isolation', () => {
    const config = getDefaultConfig();
    const args = buildServiceCliArgs('local-mcp-bridge', config, {
      id: 'proj_a',
      name: 'Project A',
      projectDir: '/tmp/project-a',
      configPath: '/tmp/project-a/mcp-config.json',
      workspaceId: 'project_a',
      bridgeId: 'project_a',
      clientName: 'Project A Bridge',
      gatewayUrl: 'ws://localhost:8768',
      enabled: true,
      autoStart: true,
    });

    expect(args).toContain('--bridge');
    expect(args).toContain('--no-kill-others');
    expect(args).toContain('--config');
    expect(args).toContain('/tmp/project-a/mcp-config.json');
    expect(args).toContain('--workspace-id');
    expect(args).toContain('project_a');
    expect(sanitizeWorkspaceId('/tmp/My Project!')).toBe('my_project');
  });

  it('omits --ngrok when includeNgrok is false for mcp-gateway reloads', () => {
    const config = getDefaultConfig();
    config.gateway.ngrokEnabled = true;
    config.gateway.ngrokAuthtoken = 'tok_123';

    const withNgrok = buildServiceCliArgs('mcp-gateway', config);
    expect(withNgrok).toContain('--ngrok');
    expect(withNgrok).toContain('--ngrok-authtoken');

    const withoutNgrok = buildServiceCliArgs('mcp-gateway', config, undefined, {
      includeNgrok: false,
    });
    expect(withoutNgrok).toContain('--no-ngrok');
    expect(withoutNgrok).not.toContain('--ngrok');
    expect(withoutNgrok).not.toContain('--ngrok-authtoken');
  });
});
