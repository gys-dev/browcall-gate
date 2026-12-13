import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { normalizeBridgeProfile, resolveUserPath } from './config-store';

describe('config-store path & bridge normalization', () => {
  it('expands ~ and strips surrounding quotes in resolveUserPath', () => {
    const home = '/Users/tester';
    expect(resolveUserPath('~', home)).toBe(path.resolve(home));
    expect(resolveUserPath('~/projects/demo', home)).toBe(path.resolve(home, 'projects/demo'));
    expect(resolveUserPath('  "~/projects/quoted"  ', home)).toBe(
      path.resolve(home, 'projects/quoted')
    );
    expect(resolveUserPath("'/tmp/single-quoted'", home)).toBe(path.resolve('/tmp/single-quoted'));
  });

  it('auto-resolves ~/desktop casing to existing directory on disk', () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'browcall-desktop-home-'));
    try {
      const desktopDir = path.join(tempHome, 'Desktop');
      fs.mkdirSync(desktopDir, { recursive: true });
      expect(resolveUserPath('~/desktop', tempHome)).toBe(desktopDir);
    } finally {
      fs.rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it('normalizes bridge paths and defaults cleanly', () => {
    const home = '/Users/tester';
    const normalized = normalizeBridgeProfile(
      {
        id: '',
        name: '',
        projectDir: '~/my-workspace',
        configPath: '',
        workspaceId: '',
        bridgeId: '',
        clientName: '',
        gatewayUrl: '',
        enabled: true,
        autoStart: false,
      },
      8768,
      home
    );

    const expectedDir = path.resolve(home, 'my-workspace');
    expect(normalized.projectDir).toBe(expectedDir);
    expect(normalized.configPath).toBe(path.join(expectedDir, 'mcp-config.json'));
    expect(normalized.id).toBe('my_workspace');
    expect(normalized.workspaceId).toBe('my_workspace');
    expect(normalized.gatewayUrl).toBe('ws://localhost:8768');
  });
});
