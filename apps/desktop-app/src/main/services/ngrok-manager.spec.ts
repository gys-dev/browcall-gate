import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChildProcess, execFileSync, spawn } from 'child_process';
import { EventEmitter } from 'events';
import {
  NgrokTunnelController,
  NgrokTunnelInfo,
  extractNgrokError,
  parseNgrokTunnels,
  resolveNgrokRunner,
  tunnelMatchesPort,
} from './ngrok-manager';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('ngrok-manager', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('parses ngrok tunnels preferring https and preserving addr', () => {
    expect(parseNgrokTunnels(null)).toBeNull();
    expect(parseNgrokTunnels({ tunnels: [] })).toBeNull();

    const parsed = parseNgrokTunnels({
      tunnels: [
        { proto: 'http', public_url: 'http://abc.ngrok-free.app', config: { addr: 'http://localhost:8767' } },
        { proto: 'https', public_url: 'https://abc.ngrok-free.app', config: { addr: 'http://localhost:8767' } },
      ],
    });
    expect(parsed).toEqual({
      publicUrl: 'https://abc.ngrok-free.app',
      addr: 'http://localhost:8767',
    });
  });

  it('matches tunnel addr against gateway port accurately', () => {
    expect(tunnelMatchesPort('http://localhost:8767', 8767)).toBe(true);
    expect(tunnelMatchesPort('127.0.0.1:8767', 8767)).toBe(true);
    expect(tunnelMatchesPort('8767', 8767)).toBe(true);
    expect(tunnelMatchesPort('http://localhost:8767/mcp', 8767)).toBe(true);
    expect(tunnelMatchesPort('http://localhost:9999', 8767)).toBe(false);
    expect(tunnelMatchesPort(undefined, 8767)).toBe(true);
  });

  it('resolves ngrok binary first and falls back to npx', () => {
    const dir = createTempDir('browcall-ngrok-');
    tempDirs.push(dir);

    const ngrokBin = path.join(dir, 'ngrok');
    const npxBin = path.join(dir, 'npx');
    fs.writeFileSync(npxBin, '#!/bin/sh\n', { mode: 0o755 });

    const npxRunner = resolveNgrokRunner(dir, null, 'darwin');
    expect(npxRunner).toEqual({
      command: npxBin,
      baseArgs: ['-y', 'ngrok'],
      useNpx: true,
    });

    fs.writeFileSync(ngrokBin, '#!/bin/sh\n', { mode: 0o755 });
    const ngrokRunner = resolveNgrokRunner(dir, null, 'darwin');
    expect(ngrokRunner).toEqual({
      command: ngrokBin,
      baseArgs: [],
      useNpx: false,
    });

    const emptyDir = createTempDir('browcall-empty-');
    tempDirs.push(emptyDir);
    expect(resolveNgrokRunner(emptyDir, null, 'darwin')).toBeNull();
  });

  it('extracts meaningful ngrok error messages from output lines', () => {
    const err = extractNgrokError(
      [
        'INFO[1234] starting web service',
        'ERROR: authentication failed: Usage of ngrok requires a verified account and authtoken (ERR_NGROK_4018)',
      ],
      1
    );
    expect(err).toContain('ERR_NGROK_4018');
  });

  it('returns existing matching tunnel without spawning a new process', async () => {
    const controller = new NgrokTunnelController();
    let spawnCalled = false;

    const url = await controller.startTunnel({
      port: 8767,
      enrichedPath: '/usr/bin',
      npmPath: null,
      fetchTunnel: async () => ({
        publicUrl: 'https://existing.ngrok-free.app',
        addr: 'http://localhost:8767',
      }),
      spawnFn: (() => {
        spawnCalled = true;
        throw new Error('should not spawn');
      }) as unknown as typeof spawn,
    });

    expect(url).toBe('https://existing.ngrok-free.app');
    expect(spawnCalled).toBe(false);
  });

  it('spawns ngrok, applies authtoken, and returns public URL once 4040 reports it', async () => {
    const controller = new NgrokTunnelController();
    const execCalls: Array<{ cmd: string; args: string[] }> = [];
    const spawnCalls: Array<{ cmd: string; args: string[] }> = [];
    const logs: string[] = [];
    let pollCount = 0;

    const mockExecFileSync = ((cmd: string, args: string[]) => {
      execCalls.push({ cmd, args });
      return Buffer.from('');
    }) as unknown as typeof execFileSync;

    const mockSpawn = ((cmd: string, args: string[]) => {
      spawnCalls.push({ cmd, args });
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: () => boolean;
        killed: boolean;
        exitCode: number | null;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.kill = () => {
        child.killed = true;
        return true;
      };
      setImmediate(() => {
        child.stdout.emit('data', Buffer.from('tunnel session started\n'));
      });
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;

    const url = await controller.startTunnel({
      port: 8767,
      authtoken: 'tok_secret_123',
      enrichedPath: '/usr/local/bin',
      npmPath: null,
      runnerOverride: { command: '/usr/local/bin/ngrok', baseArgs: [], useNpx: false },
      execFileSyncFn: mockExecFileSync,
      spawnFn: mockSpawn,
      pollIntervalMs: 10,
      maxAttempts: 5,
      onLog: (line) => logs.push(line),
      fetchTunnel: async (): Promise<NgrokTunnelInfo | null> => {
        pollCount++;
        if (pollCount >= 3) {
          return {
            publicUrl: 'https://fresh-tunnel.ngrok-free.app',
            addr: 'http://localhost:8767',
          };
        }
        return null;
      },
    });

    expect(url).toBe('https://fresh-tunnel.ngrok-free.app');
    expect(execCalls).toEqual([
      {
        cmd: '/usr/local/bin/ngrok',
        args: ['config', 'add-authtoken', 'tok_secret_123'],
      },
    ]);
    expect(spawnCalls).toEqual([
      {
        cmd: '/usr/local/bin/ngrok',
        args: ['http', '8767'],
      },
    ]);
    expect(logs.some((l) => l.includes('tunnel session started'))).toBe(true);
    controller.killOwnedChildSync();
  });

  it('rejects promptly with stderr message when ngrok exits with an error', async () => {
    const controller = new NgrokTunnelController();

    const mockSpawn = (() => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: () => boolean;
        killed: boolean;
        exitCode: number | null;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.kill = () => true;
      setImmediate(() => {
        child.stderr.emit('data', Buffer.from('ERROR: invalid authtoken (ERR_NGROK_105)\n'));
        child.exitCode = 1;
        child.emit('exit', 1);
      });
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;

    await expect(
      controller.startTunnel({
        port: 8767,
        enrichedPath: '/usr/local/bin',
        npmPath: null,
        runnerOverride: { command: '/usr/local/bin/ngrok', baseArgs: [], useNpx: false },
        spawnFn: mockSpawn,
        pollIntervalMs: 10,
        maxAttempts: 5,
        fetchTunnel: async () => null,
      })
    ).rejects.toThrow(/ERR_NGROK_105/);
  });
});
