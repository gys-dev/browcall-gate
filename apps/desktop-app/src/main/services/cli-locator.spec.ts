import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import {
  BROWCALL_CLI_PACKAGE_NAME,
  buildCliCommandArgs,
  getManagedNpmCliDir,
  getManagedNpmCliEntrypoint,
  installInterfaceCliViaNpm,
  resolveInterfaceCli,
} from './cli-locator';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('cli-locator & npm CLI resolution', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('returns missing when no override, bundled, workspace, npm, or global CLI exists', () => {
    const homeDir = createTempDir('browcall-home-');
    const cwd = createTempDir('browcall-cwd-');
    tempDirs.push(homeDir, cwd);

    const info = resolveInterfaceCli(undefined, undefined, {
      homeDir,
      cwd,
      resourcesPath: null,
      skipGlobalLookup: true,
    });

    expect(info.cliExists).toBe(false);
    expect(info.cliSource).toBe('missing');
    expect(info.cliPath).toBeNull();
    expect(info.cliVersion).toBeNull();
  });

  it('resolves managed npm CLI installation and reads package version', () => {
    const homeDir = createTempDir('browcall-home-');
    const cwd = createTempDir('browcall-cwd-');
    tempDirs.push(homeDir, cwd);

    const entrypoint = getManagedNpmCliEntrypoint(homeDir);
    fs.mkdirSync(path.dirname(entrypoint), { recursive: true });
    fs.writeFileSync(entrypoint, '#!/usr/bin/env node\nconsole.log("ok");\n', 'utf8');
    fs.writeFileSync(
      path.join(path.dirname(entrypoint), 'package.json'),
      JSON.stringify({ name: BROWCALL_CLI_PACKAGE_NAME, version: '1.2.3' }),
      'utf8'
    );

    const info = resolveInterfaceCli(undefined, undefined, {
      homeDir,
      cwd,
      resourcesPath: null,
      skipGlobalLookup: true,
    });

    expect(info.cliExists).toBe(true);
    expect(info.cliSource).toBe('npm');
    expect(info.cliPath).toBe(entrypoint);
    expect(info.cliVersion).toBe('1.2.3');
  });

  it('prefers explicit override over workspace and managed npm installations', () => {
    const homeDir = createTempDir('browcall-home-');
    const cwd = createTempDir('browcall-cwd-');
    tempDirs.push(homeDir, cwd);

    const npmEntry = getManagedNpmCliEntrypoint(homeDir);
    fs.mkdirSync(path.dirname(npmEntry), { recursive: true });
    fs.writeFileSync(npmEntry, 'console.log("npm");', 'utf8');

    const overrideFile = path.join(cwd, 'custom-cli.js');
    fs.writeFileSync(overrideFile, 'console.log("override");', 'utf8');

    const info = resolveInterfaceCli(overrideFile, undefined, {
      homeDir,
      cwd,
      resourcesPath: null,
      skipGlobalLookup: true,
    });

    expect(info.cliExists).toBe(true);
    expect(info.cliSource).toBe('override');
    expect(info.cliPath).toBe(overrideFile);
  });

  it('installs @ducy23061999/browcall-cli via npm into managed runtime dir and resolves it', async () => {
    const homeDir = createTempDir('browcall-home-');
    const fakeNpmPath = path.join(homeDir, 'fake-npm');
    fs.writeFileSync(fakeNpmPath, '#!/bin/sh\n', { mode: 0o755 });
    tempDirs.push(homeDir);

    const recordedCalls: Array<{ cmd: string; args: string[] }> = [];
    const outputs: string[] = [];

    const mockSpawn = ((cmd: string, args: string[]) => {
      recordedCalls.push({ cmd, args });
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();

      setImmediate(() => {
        child.stdout.emit('data', Buffer.from('added 12 packages in 1s\n'));
        const entry = getManagedNpmCliEntrypoint(homeDir);
        fs.mkdirSync(path.dirname(entry), { recursive: true });
        fs.writeFileSync(entry, '#!/usr/bin/env node\n', 'utf8');
        fs.writeFileSync(
          path.join(path.dirname(entry), 'package.json'),
          JSON.stringify({ name: BROWCALL_CLI_PACKAGE_NAME, version: '1.2.4' }),
          'utf8'
        );
        child.emit('exit', 0);
      });

      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;

    const result = await installInterfaceCliViaNpm({
      homeDir,
      npmPathOverride: fakeNpmPath,
      spawnFn: mockSpawn,
      onOutput: (line) => outputs.push(line),
      resolveOptions: {
        cwd: homeDir,
        resourcesPath: null,
        skipGlobalLookup: true,
      },
    });

    expect(recordedCalls).toHaveLength(1);
    expect(recordedCalls[0].cmd).toBe(fakeNpmPath);
    expect(recordedCalls[0].args).toEqual([
      'install',
      '--prefix',
      getManagedNpmCliDir(homeDir),
      '--no-audit',
      '--no-fund',
      `${BROWCALL_CLI_PACKAGE_NAME}@latest`,
    ]);
    expect(fs.existsSync(path.join(getManagedNpmCliDir(homeDir), 'package.json'))).toBe(true);
    expect(outputs.some((l) => l.includes('added 12 packages'))).toBe(true);
    expect(result.cliExists).toBe(true);
    expect(result.cliSource).toBe('npm');
    expect(result.cliVersion).toBe('1.2.4');
  });

  it('rejects with npm output when npm install exits non-zero', async () => {
    const homeDir = createTempDir('browcall-home-');
    const fakeNpmPath = path.join(homeDir, 'fake-npm');
    fs.writeFileSync(fakeNpmPath, '#!/bin/sh\n', { mode: 0o755 });
    tempDirs.push(homeDir);

    const mockSpawn = (() => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      setImmediate(() => {
        child.stderr.emit('data', Buffer.from('npm ERR! network timeout\n'));
        child.emit('exit', 1);
      });
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;

    await expect(
      installInterfaceCliViaNpm({
        homeDir,
        npmPathOverride: fakeNpmPath,
        spawnFn: mockSpawn,
      })
    ).rejects.toThrow(/npm install exited with code 1.*network timeout/);
  });

  it('builds node command args for .js CLI entrypoints and throws when missing', () => {
    expect(() =>
      buildCliCommandArgs(
        {
          cliPath: null,
          cliSource: 'missing',
          cliVersion: null,
          nodePath: '/usr/local/bin/node',
          npmPath: '/usr/local/bin/npm',
          enrichedPath: '/usr/local/bin',
          cliExists: false,
          nodeExists: true,
          npmExists: true,
        },
        ['start', '--api']
      )
    ).toThrow(/Could not locate interface-cli/);

    const built = buildCliCommandArgs(
      {
        cliPath: '/home/dev/.browcall/runtime/npm-cli/node_modules/@ducy23061999/browcall-cli/main.js',
        cliSource: 'npm',
        cliVersion: '1.2.3',
        nodePath: '/opt/homebrew/bin/node',
        npmPath: '/opt/homebrew/bin/npm',
        enrichedPath: '/opt/homebrew/bin',
        cliExists: true,
        nodeExists: true,
        npmExists: true,
      },
      ['start', '--gateway']
    );

    expect(built.command).toBe('/opt/homebrew/bin/node');
    expect(built.args).toEqual([
      '/home/dev/.browcall/runtime/npm-cli/node_modules/@ducy23061999/browcall-cli/main.js',
      'start',
      '--gateway',
    ]);
  });
});
