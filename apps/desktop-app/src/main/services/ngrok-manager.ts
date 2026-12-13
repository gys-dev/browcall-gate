import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { ChildProcess, execFileSync, execSync, spawn } from 'child_process';

export interface NgrokTunnelInfo {
  publicUrl: string;
  addr?: string;
}

export interface NgrokRunner {
  command: string;
  baseArgs: string[];
  useNpx: boolean;
}

interface RawNgrokTunnel {
  proto?: string;
  public_url?: string;
  config?: {
    addr?: string;
  };
}

export function parseNgrokTunnels(payload: unknown): NgrokTunnelInfo | null {
  if (!payload || typeof payload !== 'object') return null;
  const tunnels = (payload as { tunnels?: unknown }).tunnels;
  if (!Array.isArray(tunnels) || tunnels.length === 0) return null;

  const valid = tunnels.filter(
    (t): t is RawNgrokTunnel =>
      Boolean(t && typeof t === 'object' && typeof (t as RawNgrokTunnel).public_url === 'string')
  );
  if (valid.length === 0) return null;

  const chosen = valid.find((t) => t.proto === 'https') || valid[0];
  if (!chosen.public_url) return null;

  return {
    publicUrl: chosen.public_url,
    addr: typeof chosen.config?.addr === 'string' ? chosen.config.addr : undefined,
  };
}

export function tunnelMatchesPort(addr: string | undefined, port: number): boolean {
  if (!addr) return true;
  const trimmed = addr.trim();
  if (!trimmed) return true;
  if (trimmed === String(port)) return true;
  const match = trimmed.match(/:(\d+)(?:\/|$)/);
  if (match) {
    return Number(match[1]) === port;
  }
  return false;
}

export function extractNgrokError(lines: string[], exitCode: number | null): string {
  const cleaned = lines.map((l) => l.trim()).filter(Boolean);
  for (let i = cleaned.length - 1; i >= 0; i--) {
    const line = cleaned[i];
    if (/ERR_NGROK_|ERROR:|authentication failed|authtoken|tunnel session failed/i.test(line)) {
      return line;
    }
  }
  if (cleaned.length > 0) {
    return cleaned.slice(-2).join(' | ');
  }
  if (exitCode !== null) {
    return `ngrok exited with code ${exitCode}`;
  }
  return 'Could not establish ngrok tunnel. Ensure ngrok is installed and authenticated.';
}

function findBinaryInPath(binNames: string[], searchDirs: string[]): string | null {
  for (const dir of searchDirs) {
    if (!dir) continue;
    for (const bin of binNames) {
      const candidate = path.join(dir, bin);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function resolveNgrokRunner(
  enrichedPath: string,
  npmPath: string | null,
  platform: NodeJS.Platform = process.platform
): NgrokRunner | null {
  const dirs = enrichedPath.split(path.delimiter).filter(Boolean);
  const ngrokBins = platform === 'win32' ? ['ngrok.exe', 'ngrok.cmd', 'ngrok'] : ['ngrok'];
  const ngrokBin = findBinaryInPath(ngrokBins, dirs);
  if (ngrokBin) {
    return {
      command: ngrokBin,
      baseArgs: [],
      useNpx: false,
    };
  }

  const npxBins = platform === 'win32' ? ['npx.cmd', 'npx'] : ['npx'];
  const npxDirs = npmPath ? [path.dirname(npmPath), ...dirs] : dirs;
  const npxBin = findBinaryInPath(npxBins, npxDirs);
  if (npxBin) {
    return {
      command: npxBin,
      baseArgs: ['-y', 'ngrok'],
      useNpx: true,
    };
  }

  return null;
}

export function fetchNgrokTunnelInfo(timeoutMs = 1000): Promise<NgrokTunnelInfo | null> {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:4040/api/tunnels', (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        try {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(parseNgrokTunnels(JSON.parse(raw)));
            return;
          }
        } catch {
          // ignore
        }
        resolve(null);
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

function getListeningPidOnPort(port: number): number | undefined {
  if (process.platform === 'win32') return undefined;
  try {
    const out = execSync(`lsof -t -i:${port}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return out
      .split('\n')
      .map((s) => Number(s.trim()))
      .find((n) => Number.isFinite(n) && n > 0 && n !== process.pid);
  } catch {
    return undefined;
  }
}

export interface StartNgrokTunnelOptions {
  port: number;
  authtoken?: string;
  enrichedPath: string;
  npmPath: string | null;
  regenerate?: boolean;
  onLog?: (line: string) => void;
  onExit?: () => void;
  fetchTunnel?: () => Promise<NgrokTunnelInfo | null>;
  spawnFn?: typeof spawn;
  execFileSyncFn?: typeof execFileSync;
  runnerOverride?: NgrokRunner | null;
  pollIntervalMs?: number;
  maxAttempts?: number;
}

export class NgrokTunnelController {
  private child: ChildProcess | null = null;

  public async startTunnel(options: StartNgrokTunnelOptions): Promise<string> {
    const fetchTunnel = options.fetchTunnel || (() => fetchNgrokTunnelInfo());
    const existing = await fetchTunnel();

    if (existing) {
      if (!options.regenerate && tunnelMatchesPort(existing.addr, options.port)) {
        return existing.publicUrl;
      }
      await this.stopTunnel(options.regenerate ? undefined : options.port, fetchTunnel);
    }

    const runner =
      options.runnerOverride !== undefined
        ? options.runnerOverride
        : resolveNgrokRunner(options.enrichedPath, options.npmPath);

    if (!runner) {
      throw new Error(
        'Could not locate ngrok or npx in PATH. Install ngrok (e.g. `brew install ngrok` or `npm i -g ngrok`).'
      );
    }

    const spawnEnv = {
      ...process.env,
      PATH: options.enrichedPath,
    };

    const trimmedToken = options.authtoken?.trim();
    if (trimmedToken) {
      const execSyncImpl = options.execFileSyncFn || execFileSync;
      try {
        execSyncImpl(runner.command, [...runner.baseArgs, 'config', 'add-authtoken', trimmedToken], {
          env: spawnEnv,
          stdio: 'pipe',
        });
        options.onLog?.('Configured ngrok authtoken.');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        options.onLog?.(`Warning: ngrok config add-authtoken failed (${msg})`);
      }
    }

    const spawnImpl = options.spawnFn || spawn;
    const args = [...runner.baseArgs, 'http', String(options.port)];
    options.onLog?.(`Starting tunnel: ${runner.command} ${args.join(' ')}`);

    const child = spawnImpl(runner.command, args, {
      env: spawnEnv,
      shell: process.platform === 'win32' && runner.useNpx,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    const recentLines: string[] = [];
    let exited = false;
    let exitCode: number | null = null;
    let spawnErrorMessage: string | null = null;

    const recordChunk = (buf: Buffer) => {
      const text = buf.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        recentLines.push(trimmed);
        if (recentLines.length > 20) {
          recentLines.shift();
        }
        options.onLog?.(trimmed);
      }
    };

    child.stdout?.on('data', recordChunk);
    child.stderr?.on('data', recordChunk);

    child.on('error', (err) => {
      spawnErrorMessage = err.message;
      exited = true;
      if (this.child === child) {
        this.child = null;
      }
      options.onLog?.(`Process error: ${err.message}`);
      options.onExit?.();
    });

    child.on('exit', (code) => {
      exited = true;
      exitCode = code;
      if (this.child === child) {
        this.child = null;
      }
      options.onLog?.(`Process exited (${code !== null ? `code ${code}` : 'terminated'})`);
      options.onExit?.();
    });

    const pollIntervalMs = options.pollIntervalMs ?? 400;
    const maxAttempts = options.maxAttempts ?? (runner.useNpx ? 45 : 25);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));

      const info = await fetchTunnel();
      if (info && tunnelMatchesPort(info.addr, options.port)) {
        return info.publicUrl;
      }

      if (exited) {
        if (spawnErrorMessage) {
          throw new Error(`Failed to start ngrok: ${spawnErrorMessage}`);
        }
        throw new Error(extractNgrokError(recentLines, exitCode));
      }
    }

    this.killOwnedChildSync();
    throw new Error(
      recentLines.length > 0
        ? `Timed out waiting for ngrok URL: ${extractNgrokError(recentLines, exitCode)}`
        : 'Timed out waiting for ngrok tunnel URL on http://127.0.0.1:4040'
    );
  }

  public async stopTunnel(
    port?: number,
    fetchTunnel: () => Promise<NgrokTunnelInfo | null> = () => fetchNgrokTunnelInfo()
  ): Promise<void> {
    if (this.child) {
      const owned = this.child;
      this.child = null;
      try {
        owned.kill('SIGTERM');
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 400));
      try {
        if (!owned.killed && owned.exitCode === null) {
          owned.kill('SIGKILL');
        }
      } catch {
        // ignore
      }
    }

    const active = await fetchTunnel();
    if (active && (port === undefined || tunnelMatchesPort(active.addr, port))) {
      const pid = getListeningPidOnPort(4040);
      if (pid) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          // ignore
        }
      }
    }

    for (let i = 0; i < 6; i++) {
      const remaining = await fetchTunnel();
      if (!remaining) break;
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  public killOwnedChildSync(): void {
    if (!this.child) return;
    try {
      this.child.kill('SIGTERM');
    } catch {
      // ignore
    }
    this.child = null;
  }
}
