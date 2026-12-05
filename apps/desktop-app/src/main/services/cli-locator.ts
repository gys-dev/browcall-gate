import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync, spawn } from 'child_process';
import { CliResolutionInfo } from 'interfaces';

export const BROWCALL_CLI_PACKAGE_NAME = '@ducy23061999/browcall-cli';

export interface ResolveCliOptions {
  homeDir?: string;
  cwd?: string;
  resourcesPath?: string | null;
  skipGlobalLookup?: boolean;
}

export interface InstallCliOptions {
  nodePathOverride?: string;
  homeDir?: string;
  packageSpec?: string;
  npmPathOverride?: string;
  onOutput?: (line: string) => void;
  spawnFn?: typeof spawn;
  resolveOptions?: ResolveCliOptions;
}

export function getManagedNpmCliDir(homeDir = os.homedir()): string {
  return path.join(homeDir, '.browcall', 'runtime', 'npm-cli');
}

export function getManagedNpmCliEntrypoint(homeDir = os.homedir()): string {
  return path.join(
    getManagedNpmCliDir(homeDir),
    'node_modules',
    '@ducy23061999',
    'browcall-cli',
    'main.js'
  );
}

function findNvmBinaries(binName: string, homeDir = os.homedir()): string[] {
  const nvmDir = path.join(homeDir, '.nvm/versions/node');
  if (!fs.existsSync(nvmDir)) return [];
  try {
    const versions = fs.readdirSync(nvmDir).sort().reverse();
    return versions
      .map((v) => path.join(nvmDir, v, 'bin', binName))
      .filter((p) => fs.existsSync(p));
  } catch {
    return [];
  }
}

export function resolveNodeBinary(overridePath?: string, homeDir = os.homedir()): string | null {
  if (overridePath && fs.existsSync(overridePath)) {
    return overridePath;
  }

  const candidates = [
    '/opt/homebrew/bin/node',
    ...findNvmBinaries('node', homeDir),
    path.join(homeDir, '.volta/bin/node'),
    path.join(homeDir, '.local/share/fnm/aliases/default/bin/node'),
    '/usr/local/bin/node',
    '/usr/bin/node',
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  // Try PATH via `which node`
  try {
    const whichNode = execSync('which node', {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    if (whichNode && fs.existsSync(whichNode)) {
      return whichNode;
    }
  } catch {
    // ignore
  }

  // Fallback to Electron binary (requires ELECTRON_RUN_AS_NODE=1 when spawning JS)
  if (process.execPath && fs.existsSync(process.execPath)) {
    return process.execPath;
  }

  return null;
}

export function resolveNpmBinary(
  nodePath: string | null,
  enrichedPath: string,
  homeDir = os.homedir()
): string | null {
  const npmBinName = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const candidates: string[] = [];

  if (nodePath && nodePath !== process.execPath) {
    candidates.push(path.join(path.dirname(nodePath), npmBinName));
  }

  candidates.push(
    '/opt/homebrew/bin/npm',
    ...findNvmBinaries(npmBinName, homeDir),
    path.join(homeDir, '.volta/bin', npmBinName),
    path.join(homeDir, '.local/share/fnm/aliases/default/bin', npmBinName),
    '/usr/local/bin/npm',
    '/usr/bin/npm'
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  try {
    const cmd = process.platform === 'win32' ? 'where npm' : 'which npm';
    const resolved = execSync(cmd, {
      encoding: 'utf8',
      env: { ...process.env, PATH: enrichedPath },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
      .split(/\r?\n/)[0]
      .trim();
    if (resolved && fs.existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // ignore
  }

  return null;
}

export function buildEnrichedPath(nodePath: string | null, homeDir = os.homedir()): string {
  const baseParts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const managedNpmBin = path.join(getManagedNpmCliDir(homeDir), 'node_modules', '.bin');
  const extraParts = [
    nodePath && nodePath !== process.execPath ? path.dirname(nodePath) : '',
    managedNpmBin,
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    path.join(homeDir, '.npm-global/bin'),
    path.join(homeDir, '.volta/bin'),
    path.join(homeDir, '.local/share/fnm/aliases/default/bin'),
    path.join(homeDir, '.local/bin'),
  ].filter(Boolean);

  return Array.from(new Set([...extraParts, ...baseParts])).join(path.delimiter);
}

function readCliVersion(cliPath: string | null): string | null {
  if (!cliPath) return null;
  try {
    const resolved = fs.realpathSync(cliPath);
    const pkgPath = path.join(path.dirname(resolved), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function buildInfo(params: {
  cliPath: string | null;
  cliSource: CliResolutionInfo['cliSource'];
  nodePath: string | null;
  npmPath: string | null;
  enrichedPath: string;
}): CliResolutionInfo {
  const cliExists = Boolean(params.cliPath && fs.existsSync(params.cliPath));
  return {
    cliPath: params.cliPath,
    cliSource: params.cliSource,
    cliVersion: cliExists ? readCliVersion(params.cliPath) : null,
    nodePath: params.nodePath,
    npmPath: params.npmPath,
    enrichedPath: params.enrichedPath,
    cliExists,
    nodeExists: Boolean(params.nodePath && fs.existsSync(params.nodePath)),
    npmExists: Boolean(params.npmPath && fs.existsSync(params.npmPath)),
  };
}

export function resolveInterfaceCli(
  cliPathOverride?: string,
  nodePathOverride?: string,
  options?: ResolveCliOptions
): CliResolutionInfo {
  const homeDir = options?.homeDir || os.homedir();
  const cwd = options?.cwd || process.cwd();
  const nodePath = resolveNodeBinary(nodePathOverride, homeDir);
  const enrichedPath = buildEnrichedPath(nodePath, homeDir);
  const npmPath = resolveNpmBinary(nodePath, enrichedPath, homeDir);

  if (cliPathOverride && fs.existsSync(cliPathOverride)) {
    return buildInfo({
      cliPath: path.resolve(cliPathOverride),
      cliSource: 'override',
      nodePath,
      npmPath,
      enrichedPath,
    });
  }

  const resourcesPath =
    options?.resourcesPath !== undefined
      ? options.resourcesPath
      : (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;

  if (resourcesPath) {
    const bundledDir = path.join(resourcesPath, 'interface-cli');
    const bundledMain = path.join(bundledDir, 'main.js');
    if (fs.existsSync(bundledMain)) {
      let resolvedBundled = bundledMain;

      // On Linux AppImage, process.resourcesPath lives inside an ephemeral FUSE mount.
      // Mirror the runtime to ~/.browcall/runtime/interface-cli so systemd units survive reboots.
      if (process.platform === 'linux' && process.env.APPIMAGE) {
        const persistentDir = path.join(homeDir, '.browcall', 'runtime', 'interface-cli');
        const persistentMain = path.join(persistentDir, 'main.js');
        try {
          const srcStat = fs.statSync(bundledMain);
          const dstExists = fs.existsSync(persistentMain);
          const dstStat = dstExists ? fs.statSync(persistentMain) : null;
          if (!dstStat || dstStat.size !== srcStat.size || srcStat.mtimeMs > dstStat.mtimeMs) {
            fs.mkdirSync(persistentDir, { recursive: true });
            fs.cpSync(bundledDir, persistentDir, { recursive: true });
          }
          resolvedBundled = persistentMain;
        } catch {
          // fallback to mounted path if copy fails
        }
      }

      return buildInfo({
        cliPath: resolvedBundled,
        cliSource: 'bundled',
        nodePath,
        npmPath,
        enrichedPath,
      });
    }
  }

  const workspaceCandidates = [
    path.resolve(cwd, 'dist/apps/interface-cli/main.js'),
    path.resolve(__dirname, '../interface-cli/main.js'),
    path.resolve(__dirname, '../../dist/apps/interface-cli/main.js'),
    path.resolve(__dirname, '../../../dist/apps/interface-cli/main.js'),
  ];

  for (const candidate of workspaceCandidates) {
    if (fs.existsSync(candidate)) {
      return buildInfo({
        cliPath: candidate,
        cliSource: 'workspace',
        nodePath,
        npmPath,
        enrichedPath,
      });
    }
  }

  const managedNpmMain = getManagedNpmCliEntrypoint(homeDir);
  if (fs.existsSync(managedNpmMain)) {
    return buildInfo({
      cliPath: managedNpmMain,
      cliSource: 'npm',
      nodePath,
      npmPath,
      enrichedPath,
    });
  }

  if (!options?.skipGlobalLookup) {
    try {
      const globalBin = execSync('which browcall || which browcall-cli || which interface-cli', {
        encoding: 'utf8',
        env: { ...process.env, PATH: enrichedPath },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
        .split('\n')[0]
        .trim();
      if (globalBin && fs.existsSync(globalBin)) {
        let resolvedGlobal = globalBin;
        try {
          const real = fs.realpathSync(globalBin);
          if (real.endsWith('.js') && fs.existsSync(real)) {
            resolvedGlobal = real;
          }
        } catch {
          // keep original binary path
        }
        return buildInfo({
          cliPath: resolvedGlobal,
          cliSource: 'global',
          nodePath,
          npmPath,
          enrichedPath,
        });
      }
    } catch {
      // ignore
    }
  }

  return buildInfo({
    cliPath: null,
    cliSource: 'missing',
    nodePath,
    npmPath,
    enrichedPath,
  });
}

export async function installInterfaceCliViaNpm(
  options: InstallCliOptions = {}
): Promise<CliResolutionInfo> {
  const homeDir = options.homeDir || os.homedir();
  const nodePath = resolveNodeBinary(options.nodePathOverride, homeDir);
  const enrichedPath = buildEnrichedPath(nodePath, homeDir);
  const npmPath = options.npmPathOverride || resolveNpmBinary(nodePath, enrichedPath, homeDir);

  if (!npmPath || !fs.existsSync(npmPath)) {
    throw new Error(
      'npm binary not found. Please install Node.js / npm or set a custom interface-cli path in Settings & Boot.'
    );
  }

  const installDir = getManagedNpmCliDir(homeDir);
  fs.mkdirSync(installDir, { recursive: true });

  const runtimePkgPath = path.join(installDir, 'package.json');
  if (!fs.existsSync(runtimePkgPath)) {
    fs.writeFileSync(
      runtimePkgPath,
      JSON.stringify(
        {
          name: 'browcall-managed-cli',
          private: true,
          description: 'Managed runtime installation for @ducy23061999/browcall-cli',
        },
        null,
        2
      ),
      'utf8'
    );
  }

  const packageSpec = options.packageSpec || `${BROWCALL_CLI_PACKAGE_NAME}@latest`;
  const spawnImpl = options.spawnFn || spawn;
  const npmBinDir = path.dirname(npmPath);
  const spawnPath = [npmBinDir, enrichedPath].filter(Boolean).join(path.delimiter);
  const args = ['install', '--prefix', installDir, '--no-audit', '--no-fund', packageSpec];

  options.onOutput?.(`Running: ${npmPath} ${args.join(' ')}`);

  await new Promise<void>((resolve, reject) => {
    const child = spawnImpl(npmPath, args, {
      cwd: installDir,
      env: {
        ...process.env,
        PATH: spawnPath,
      },
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const recentLines: string[] = [];
    const handleChunk = (buf: Buffer) => {
      const text = buf.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trimEnd();
        if (!trimmed) continue;
        recentLines.push(trimmed);
        if (recentLines.length > 20) {
          recentLines.shift();
        }
        options.onOutput?.(trimmed);
      }
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);
    child.on('error', (err) => {
      reject(new Error(`Failed to launch npm: ${err.message}`));
    });
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const tail = recentLines.slice(-5).join(' | ');
        reject(
          new Error(
            `npm install exited with code ${code}${tail ? `: ${tail}` : ''}`
          )
        );
      }
    });
  });

  const entrypoint = getManagedNpmCliEntrypoint(homeDir);
  if (!fs.existsSync(entrypoint)) {
    throw new Error(
      `npm install completed, but entrypoint was not found at ${entrypoint}`
    );
  }

  return resolveInterfaceCli(undefined, options.nodePathOverride, {
    homeDir,
    ...options.resolveOptions,
  });
}

export function buildCliCommandArgs(
  cliInfo: CliResolutionInfo,
  cliArgs: string[]
): { command: string; args: string[]; extraEnv: Record<string, string> } {
  if (!cliInfo.cliPath) {
    throw new Error('Could not locate interface-cli (dist/apps/interface-cli/main.js or global browcall)');
  }

  const extraEnv: Record<string, string> = {
    PATH: cliInfo.enrichedPath,
  };

  if (cliInfo.cliPath.endsWith('.js')) {
    const runner = cliInfo.nodePath || process.execPath;
    if (runner === process.execPath && !runner.endsWith('/node')) {
      extraEnv['ELECTRON_RUN_AS_NODE'] = '1';
    }
    return {
      command: runner,
      args: [cliInfo.cliPath, ...cliArgs],
      extraEnv,
    };
  }

  return {
    command: cliInfo.cliPath,
    args: cliArgs,
    extraEnv,
  };
}
