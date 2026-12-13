import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { ChildProcess, execSync, spawn } from 'child_process';
import {
  BridgeProfile,
  CliInstallState,
  CliResolutionInfo,
  DesktopConfig,
  DesktopSnapshot,
  GatewayBridgesResponse,
  GatewayHealthResponse,
  GptApiHealthResponse,
  ManagedOwner,
  ServiceKind,
  ServiceRuntimeState,
} from 'interfaces';
import { AutoStartManager, buildServiceCliArgs } from './autostart-manager';
import {
  BROWCALL_CLI_PACKAGE_NAME,
  buildCliCommandArgs,
  getManagedNpmCliDir,
  installInterfaceCliViaNpm,
  resolveInterfaceCli,
} from './cli-locator';
import { ConfigStore, resolveUserPath } from './config-store';
import { LogManager } from './log-manager';
import { NgrokTunnelController, fetchNgrokTunnelInfo, tunnelMatchesPort } from './ngrok-manager';

interface SpawnedProcessRecord {
  id: string;
  kind: ServiceKind;
  name: string;
  child: ChildProcess;
  startedAt: number;
  lastError?: string;
}

function fetchJson<T>(url: string, timeoutMs = 1200): Promise<T | null> {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        try {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(JSON.parse(raw) as T);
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

function getListeningPid(port: number): number | undefined {
  if (process.platform === 'win32') return undefined;
  try {
    const out = execSync(`lsof -t -i:${port}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const first = out.split('\n').map((s) => Number(s.trim())).find((n) => Number.isFinite(n) && n > 0);
    return first;
  } catch {
    return undefined;
  }
}

function findBridgePidByConfig(configPath: string): number | undefined {
  if (process.platform === 'win32') return undefined;
  try {
    const out = execSync('ps -eo pid=,args=', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const line of out.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const spaceIdx = trimmed.indexOf(' ');
      if (spaceIdx <= 0) continue;
      const pid = Number(trimmed.slice(0, spaceIdx).trim());
      const cmd = trimmed.slice(spaceIdx + 1);
      if (
        Number.isFinite(pid) &&
        pid !== process.pid &&
        cmd.includes('local-mcp-bridge') &&
        cmd.includes(configPath)
      ) {
        return pid;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export class ServiceSupervisor {
  private children = new Map<string, SpawnedProcessRecord>();
  private lastErrors = new Map<string, string>();
  private startingIds = new Set<string>();
  private pollTimer: NodeJS.Timeout | null = null;
  private snapshotListeners = new Set<(snapshot: DesktopSnapshot) => void>();
  private latestSnapshot: DesktopSnapshot | null = null;
  private pollIntervalMs = 2500;
  private cliInstallState: CliInstallState = {
    status: 'idle',
    packageName: BROWCALL_CLI_PACKAGE_NAME,
    installDir: getManagedNpmCliDir(),
  };
  private activeCliInstallPromise: Promise<CliResolutionInfo> | null = null;
  private attemptedStartupCliInstall = false;
  private ngrokController = new NgrokTunnelController();
  private ngrokError: string | null = null;
  private activeNgrokPromise: Promise<DesktopSnapshot> | null = null;

  constructor(
    private readonly configStore: ConfigStore,
    private readonly logManager: LogManager,
    private readonly autoStartManager: AutoStartManager
  ) { }

  public onSnapshot(listener: (snapshot: DesktopSnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  public startPolling(intervalMs = 2500): void {
    this.pollIntervalMs = intervalMs;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
    }
    this.logManager.startTailPolling(() => {
      const cfg = this.configStore.load();
      return [
        'gpt-auto-api',
        'mcp-gateway',
        ...cfg.bridges.map((b) => `bridge:${b.id}`),
      ];
    });
    void this.refreshSnapshot();
    this.pollTimer = setInterval(() => {
      void this.refreshSnapshot();
    }, this.pollIntervalMs);
    this.pollTimer.unref();
  }

  public setPollCadence(intervalMs: number): void {
    if (this.pollIntervalMs === intervalMs) return;
    this.startPolling(intervalMs);
  }

  public stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.logManager.stopTailPolling();
  }

  public getLatestSnapshot(): DesktopSnapshot | null {
    return this.latestSnapshot;
  }

  private emitCliInstallState(): void {
    if (!this.latestSnapshot) return;
    const updated: DesktopSnapshot = {
      ...this.latestSnapshot,
      cliInstallState: { ...this.cliInstallState },
      updatedAt: new Date().toISOString(),
    };
    this.latestSnapshot = updated;
    for (const listener of this.snapshotListeners) {
      listener(updated);
    }
  }

  public async installCliViaNpm(): Promise<CliResolutionInfo> {
    if (this.activeCliInstallPromise) {
      return await this.activeCliInstallPromise;
    }

    const config = this.configStore.load();
    this.cliInstallState = {
      status: 'installing',
      packageName: BROWCALL_CLI_PACKAGE_NAME,
      installDir: getManagedNpmCliDir(),
      message: `Installing ${BROWCALL_CLI_PACKAGE_NAME}@latest via npm...`,
      updatedAt: new Date().toISOString(),
    };
    this.emitCliInstallState();

    this.activeCliInstallPromise = (async () => {
      try {
        const resolved = await installInterfaceCliViaNpm({
          nodePathOverride: config.nodePathOverride,
          onOutput: (line) => {
            this.logManager.append('cli-installer', line);
            this.cliInstallState = {
              ...this.cliInstallState,
              message: line,
              updatedAt: new Date().toISOString(),
            };
            this.emitCliInstallState();
          },
        });

        this.cliInstallState = {
          status: 'installed',
          packageName: BROWCALL_CLI_PACKAGE_NAME,
          installDir: getManagedNpmCliDir(),
          message: `Installed ${BROWCALL_CLI_PACKAGE_NAME}${resolved.cliVersion ? ` v${resolved.cliVersion}` : ''}`,
          updatedAt: new Date().toISOString(),
        };
        this.logManager.append(
          'cli-installer',
          `[Desktop] ${this.cliInstallState.message} (${resolved.cliPath})`
        );
        return resolved;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.cliInstallState = {
          status: 'error',
          packageName: BROWCALL_CLI_PACKAGE_NAME,
          installDir: getManagedNpmCliDir(),
          lastError: message,
          updatedAt: new Date().toISOString(),
        };
        this.logManager.append('cli-installer', `[Desktop] npm install failed: ${message}`);
        throw err;
      } finally {
        this.activeCliInstallPromise = null;
        await this.refreshSnapshot();
      }
    })();

    return await this.activeCliInstallPromise;
  }

  public async ensureCliAvailable(config = this.configStore.load()): Promise<CliResolutionInfo> {
    const current = resolveInterfaceCli(config.cliPathOverride, config.nodePathOverride);
    if (current.cliExists) {
      return current;
    }
    this.logManager.append(
      'cli-installer',
      `[Desktop] interface-cli not found; resolving by installing ${BROWCALL_CLI_PACKAGE_NAME} via npm...`
    );
    await this.installCliViaNpm();
    const resolved = resolveInterfaceCli(config.cliPathOverride, config.nodePathOverride);
    if (!resolved.cliExists) {
      throw new Error('Could not locate interface-cli after npm installation');
    }
    return resolved;
  }

  public async refreshSnapshot(): Promise<DesktopSnapshot> {
    const config = this.configStore.load();
    const cliInfo = resolveInterfaceCli(config.cliPathOverride, config.nodePathOverride);
    const autostart = this.autoStartManager.getDiagnostics(config, config.app.launchAtLogin);

    const [apiHealth, gatewayHealth, gatewayBridges, ngrokTunnel] = await Promise.all([
      fetchJson<GptApiHealthResponse>(`http://127.0.0.1:${config.api.httpPort}/health`),
      fetchJson<GatewayHealthResponse>(`http://127.0.0.1:${config.gateway.httpPort}/health`),
      fetchJson<GatewayBridgesResponse>(`http://127.0.0.1:${config.gateway.httpPort}/bridges`),
      fetchNgrokTunnelInfo(1200),
    ]);

    const ngrokUrl = ngrokTunnel?.publicUrl || null;

    const unitMap = new Map(autostart.units.map((u) => [u.id, u]));

    const services: ServiceRuntimeState[] = [];

    // 1. gpt-auto-api
    const apiUnit = unitMap.get('gpt-auto-api');
    const apiChild = this.children.get('gpt-auto-api');
    const apiExternalPid =
      apiChild?.child.pid || apiUnit?.pid || (apiHealth ? getListeningPid(config.api.httpPort) : undefined);
    const apiRunning = Boolean(apiHealth || apiChild || apiUnit?.active);
    const apiOwner: ManagedOwner = apiUnit?.active
      ? apiUnit.mechanism === 'launchd'
        ? 'launchd'
        : apiUnit.mechanism === 'systemd'
          ? 'systemd'
          : 'autostart'
      : apiChild
        ? 'gui'
        : apiHealth
          ? 'external'
          : 'stopped';

    services.push({
      id: 'gpt-auto-api',
      kind: 'gpt-auto-api',
      name: 'GPT Auto API',
      status: this.startingIds.has('gpt-auto-api') && !apiRunning
        ? 'starting'
        : apiRunning
          ? 'running'
          : this.lastErrors.has('gpt-auto-api')
            ? 'error'
            : 'stopped',
      owner: apiOwner,
      pid: apiExternalPid,
      uptimeMs: apiHealth?.uptimeMs ?? (apiChild ? Date.now() - apiChild.startedAt : undefined),
      httpPort: config.api.httpPort,
      wsPort: config.api.wsPort,
      lastError: this.lastErrors.get('gpt-auto-api'),
      autoStartEnabled: config.api.autoStart,
    });

    // 2. mcp-gateway
    const gwUnit = unitMap.get('mcp-gateway');
    const gwChild = this.children.get('mcp-gateway');
    const gwExternalPid =
      gwChild?.child.pid || gwUnit?.pid || (gatewayHealth ? getListeningPid(config.gateway.httpPort) : undefined);
    const gwRunning = Boolean(gatewayHealth || gwChild || gwUnit?.active);
    const gwOwner: ManagedOwner = gwUnit?.active
      ? gwUnit.mechanism === 'launchd'
        ? 'launchd'
        : gwUnit.mechanism === 'systemd'
          ? 'systemd'
          : 'autostart'
      : gwChild
        ? 'gui'
        : gatewayHealth
          ? 'external'
          : 'stopped';

    services.push({
      id: 'mcp-gateway',
      kind: 'mcp-gateway',
      name: 'MCP Gateway',
      status: this.startingIds.has('mcp-gateway') && !gwRunning
        ? 'starting'
        : gwRunning
          ? 'running'
          : this.lastErrors.has('mcp-gateway')
            ? 'error'
            : 'stopped',
      owner: gwOwner,
      pid: gwExternalPid,
      uptimeMs: gatewayHealth?.uptimeMs ?? (gwChild ? Date.now() - gwChild.startedAt : undefined),
      httpPort: config.gateway.httpPort,
      wsPort: config.gateway.wsPort,
      lastError: this.lastErrors.get('mcp-gateway'),
      autoStartEnabled: config.gateway.autoStart,
    });

    // 3. local-mcp-bridge list
    for (const bridge of config.bridges) {
      const id = `bridge:${bridge.id}`;
      const unit = unitMap.get(id);
      const child = this.children.get(id);
      const connectedBridge = gatewayBridges?.bridges?.find(
        (b) => b.workspaceId === bridge.workspaceId || b.bridgeId === bridge.bridgeId
      );
      const pid = child?.child.pid || unit?.pid || findBridgePidByConfig(bridge.configPath);
      const isRunning = Boolean(child || unit?.active || pid || connectedBridge);
      const owner: ManagedOwner = unit?.active
        ? unit.mechanism === 'launchd'
          ? 'launchd'
          : unit.mechanism === 'systemd'
            ? 'systemd'
            : 'autostart'
        : child
          ? 'gui'
          : pid || connectedBridge
            ? 'external'
            : 'stopped';

      services.push({
        id,
        kind: 'local-mcp-bridge',
        name: bridge.clientName || bridge.workspaceId,
        status: this.startingIds.has(id) && !isRunning
          ? 'starting'
          : isRunning
            ? 'running'
            : this.lastErrors.has(id)
              ? 'error'
              : 'stopped',
        owner,
        pid,
        uptimeMs: child ? Date.now() - child.startedAt : undefined,
        lastError: this.lastErrors.get(id),
        autoStartEnabled: bridge.autoStart,
      });
    }

    const snapshot: DesktopSnapshot = {
      config,
      services,
      apiHealth,
      gatewayHealth,
      gatewayBridges,
      ngrokUrl,
      ngrokError: ngrokUrl ? null : this.ngrokError,
      autostart,
      cliInfo,
      cliInstallState: { ...this.cliInstallState },
      updatedAt: new Date().toISOString(),
    };

    this.latestSnapshot = snapshot;
    for (const listener of this.snapshotListeners) {
      listener(snapshot);
    }

    if (!cliInfo.cliExists && !this.attemptedStartupCliInstall && !this.activeCliInstallPromise) {
      this.attemptedStartupCliInstall = true;
      this.logManager.append(
        'cli-installer',
        `[Desktop] interface-cli missing on startup; installing ${BROWCALL_CLI_PACKAGE_NAME} via npm...`
      );
      void this.installCliViaNpm().catch(() => {
        // Error captured in cliInstallState and surfaced in snapshot
      });
    }

    return snapshot;
  }

  public async startService(id: string): Promise<DesktopSnapshot> {
    const config = this.configStore.load();
    this.lastErrors.delete(id);
    this.startingIds.add(id);

    try {
      const autostart = this.autoStartManager.getDiagnostics(config, config.app.launchAtLogin);
      const unit = autostart.units.find((u) => u.id === id);

      // If an OS auto-start unit is installed & enabled, delegate lifecycle to launchd / systemd
      if (unit?.installed && unit.enabled && (unit.mechanism === 'launchd' || unit.mechanism === 'systemd')) {
        this.logManager.append(id, `[Desktop] Starting OS service unit (${unit.label})...`);
        const started = this.autoStartManager.startUnit(unit.label);
        if (started) {
          return await this.refreshSnapshot();
        }
      }

      if (this.children.has(id)) {
        return await this.refreshSnapshot();
      }

      const cliInfo = await this.ensureCliAvailable(config);
      const { kind, bridge } = this.resolveTarget(id, config);
      let spawnCwd = os.homedir();
      if (bridge) {
        const resolvedProjectDir = resolveUserPath(bridge.projectDir);
        if (!fs.existsSync(resolvedProjectDir) || !fs.statSync(resolvedProjectDir).isDirectory()) {
          throw new Error(`Project directory does not exist: ${resolvedProjectDir}`);
        }
        spawnCwd = resolvedProjectDir;
      }

      const cliArgs = buildServiceCliArgs(kind, config, bridge, { includeNgrok: false });
      const { command, args, extraEnv } = buildCliCommandArgs(cliInfo, cliArgs);
      if ((command.includes('/') || command.includes('\\')) && !fs.existsSync(command)) {
        throw new Error(`Node/CLI binary not found: ${command}`);
      }

      this.logManager.append(id, `[Desktop] Spawning via interface-cli: ${command} ${args.join(' ')}`);

      const child = spawn(command, args, {
        cwd: spawnCwd,
        env: {
          ...process.env,
          ...extraEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const record: SpawnedProcessRecord = {
        id,
        kind,
        name: bridge?.clientName || id,
        child,
        startedAt: Date.now(),
      };
      this.children.set(id, record);

      child.stdout?.on('data', (buf: Buffer) => {
        this.logManager.append(id, buf.toString('utf8'));
      });

      child.stderr?.on('data', (buf: Buffer) => {
        this.logManager.append(id, buf.toString('utf8'));
      });

      child.on('exit', (code, signal) => {
        this.children.delete(id);
        this.startingIds.delete(id);
        if (code !== null && code !== 0) {
          this.lastErrors.set(id, `Process exited with code ${code}`);
        }
        this.logManager.append(
          id,
          `[Desktop] Process exited (${code !== null ? `code ${code}` : `signal ${signal}`})`
        );
        void this.refreshSnapshot();
      });

      child.on('error', (err) => {
        this.children.delete(id);
        this.startingIds.delete(id);
        this.lastErrors.set(id, err.message);
        this.logManager.append(id, `[Desktop] Failed to spawn: ${err.message}`);
        void this.refreshSnapshot();
      });

      setTimeout(() => {
        this.startingIds.delete(id);
        void this.refreshSnapshot();
      }, 1500).unref();

      if (kind === 'mcp-gateway' && config.gateway.ngrokEnabled) {
        void this.ensureGatewayNgrokTunnel();
      }

      return await this.refreshSnapshot();
    } catch (err: any) {
      this.startingIds.delete(id);
      this.lastErrors.set(id, err?.message || String(err));
      this.logManager.append(id, `[Desktop] Start error: ${err?.message || err}`);
      return await this.refreshSnapshot();
    }
  }

  public async stopService(id: string): Promise<DesktopSnapshot> {
    const config = this.configStore.load();
    this.startingIds.delete(id);

    const autostart = this.autoStartManager.getDiagnostics(config, config.app.launchAtLogin);
    const unit = autostart.units.find((u) => u.id === id);

    if (unit?.installed && unit.active && (unit.mechanism === 'launchd' || unit.mechanism === 'systemd')) {
      this.logManager.append(id, `[Desktop] Stopping OS service unit (${unit.label})...`);
      this.autoStartManager.stopUnit(unit.label);
    }

    const childRecord = this.children.get(id);
    if (childRecord) {
      this.logManager.append(id, '[Desktop] Sending SIGTERM to managed child process...');
      try {
        childRecord.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 600));
      if (this.children.has(id)) {
        try {
          childRecord.child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      this.children.delete(id);
    } else {
      // Stop external instance cleanly through interface-cli stop
      await this.stopExternalViaCli(id, config);
    }

    return await this.refreshSnapshot();
  }

  private async stopExternalViaCli(id: string, config: DesktopConfig): Promise<void> {
    try {
      const cliInfo = resolveInterfaceCli(config.cliPathOverride, config.nodePathOverride);
      if (!cliInfo.cliPath) return;

      const { kind, bridge } = this.resolveTarget(id, config);
      const stopArgs = ['stop'];
      if (kind === 'gpt-auto-api') {
        stopArgs.push('--api');
      } else if (kind === 'mcp-gateway') {
        stopArgs.push('--gateway');
      } else if (bridge) {
        stopArgs.push('--bridge', '--config', bridge.configPath);
      }

      const { command, args, extraEnv } = buildCliCommandArgs(cliInfo, stopArgs);
      this.logManager.append(id, `[Desktop] Stopping external process via interface-cli: ${args.join(' ')}`);
      await new Promise<void>((resolve) => {
        const proc = spawn(command, args, {
          env: { ...process.env, ...extraEnv },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        proc.on('exit', () => resolve());
        proc.on('error', () => resolve());
      });

      if (kind === 'gpt-auto-api') {
        this.killPortIfRemaining(config.api.httpPort);
        this.killPortIfRemaining(config.api.wsPort);
      } else if (kind === 'mcp-gateway') {
        this.killPortIfRemaining(config.gateway.httpPort);
        this.killPortIfRemaining(config.gateway.wsPort);
      }
    } catch {
      // ignore
    }
  }

  private killPortIfRemaining(port: number): void {
    const pid = getListeningPid(port);
    if (pid && pid !== process.pid) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // ignore
      }
    }
  }

  public async restartService(id: string): Promise<DesktopSnapshot> {
    await this.stopService(id);
    await new Promise((r) => setTimeout(r, 400));
    return await this.startService(id);
  }

  public async startAll(): Promise<DesktopSnapshot> {
    const config = this.configStore.load();
    await this.startService('gpt-auto-api');
    await this.startService('mcp-gateway');

    // Give gateway WS a brief moment to bind before starting bridges
    await new Promise((r) => setTimeout(r, 500));
    for (const bridge of config.bridges) {
      if (bridge.enabled) {
        await this.startService(`bridge:${bridge.id}`);
      }
    }
    return await this.refreshSnapshot();
  }

  public async stopAll(): Promise<DesktopSnapshot> {
    const config = this.configStore.load();
    for (const bridge of config.bridges) {
      await this.stopService(`bridge:${bridge.id}`);
    }
    await this.stopService('mcp-gateway');
    await this.stopService('gpt-auto-api');
    return await this.refreshSnapshot();
  }

  public async generateBridgeConfig(bridge: BridgeProfile): Promise<string> {
    const config = this.configStore.load();
    const resolvedProjectDir = resolveUserPath(bridge.projectDir);
    const resolvedConfigPath = bridge.configPath?.trim()
      ? resolveUserPath(bridge.configPath)
      : path.join(resolvedProjectDir, 'mcp-config.json');

    if (!fs.existsSync(resolvedProjectDir)) {
      throw new Error(`Project directory does not exist: ${resolvedProjectDir}`);
    }
    if (!fs.statSync(resolvedProjectDir).isDirectory()) {
      throw new Error(`Project path is not a directory: ${resolvedProjectDir}`);
    }

    const cliInfo = await this.ensureCliAvailable(config);
    const cliArgs = [
      'generate-config',
      '--project-dir',
      resolvedProjectDir,
      '--config',
      resolvedConfigPath,
      '--port-ws',
      String(config.gateway.wsPort),
      '--workspace-id',
      bridge.workspaceId,
      '--bridge-id',
      bridge.bridgeId,
      '--client-name',
      bridge.clientName,
      '--gateway-url',
      bridge.gatewayUrl || `ws://localhost:${config.gateway.wsPort}`,
    ];
    const { command, args, extraEnv } = buildCliCommandArgs(cliInfo, cliArgs);
    if ((command.includes('/') || command.includes('\\')) && !fs.existsSync(command)) {
      throw new Error(`Node/CLI binary not found: ${command}`);
    }

    return await new Promise<string>((resolve, reject) => {
      const proc = spawn(command, args, {
        cwd: resolvedProjectDir,
        env: { ...process.env, ...extraEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      proc.stdout?.on('data', (d: Buffer) => (output += d.toString('utf8')));
      proc.stderr?.on('data', (d: Buffer) => (output += d.toString('utf8')));
      proc.on('exit', (code) => {
        if (code === 0) {
          this.logManager.append(`bridge:${bridge.id}`, output);
          resolve(resolvedConfigPath);
        } else {
          reject(new Error(output || `generate-config exited with code ${code}`));
        }
      });
      proc.on('error', reject);
    });
  }

  private async ensureGatewayNgrokTunnel(): Promise<void> {
    const config = this.configStore.load();
    const existing = await fetchNgrokTunnelInfo(800);
    if (existing && tunnelMatchesPort(existing.addr, config.gateway.httpPort)) {
      return;
    }
    await this.generateGatewayNgrokUrl();
  }

  public async generateGatewayNgrokUrl(options?: {
    regenerate?: boolean;
  }): Promise<DesktopSnapshot> {
    if (this.activeNgrokPromise) {
      return await this.activeNgrokPromise;
    }

    this.activeNgrokPromise = (async () => {
      const config = this.configStore.load();
      this.ngrokError = null;

      try {
        // Ensure mcp-gateway is running so the generated ngrok URL immediately serves /mcp & /sse
        let gwHealth = await fetchJson<GatewayHealthResponse>(
          `http://127.0.0.1:${config.gateway.httpPort}/health`
        );
        if (!gwHealth) {
          this.logManager.append(
            'mcp-gateway',
            '[Ngrok] Starting mcp-gateway before generating ngrok URL...'
          );
          await this.startService('mcp-gateway');
          for (let i = 0; i < 12; i++) {
            await new Promise((r) => setTimeout(r, 400));
            gwHealth = await fetchJson<GatewayHealthResponse>(
              `http://127.0.0.1:${config.gateway.httpPort}/health`
            );
            if (gwHealth) break;
          }
          if (!gwHealth) {
            const startErr = this.lastErrors.get('mcp-gateway');
            throw new Error(
              startErr
                ? `mcp-gateway failed to start: ${startErr}`
                : `mcp-gateway did not respond on port ${config.gateway.httpPort}`
            );
          }
        }

        const cliInfo = resolveInterfaceCli(config.cliPathOverride, config.nodePathOverride);
        const publicUrl = await this.ngrokController.startTunnel({
          port: config.gateway.httpPort,
          authtoken: config.gateway.ngrokAuthtoken,
          enrichedPath: cliInfo.enrichedPath,
          npmPath: cliInfo.npmPath,
          regenerate: Boolean(options?.regenerate),
          onLog: (line) => this.logManager.append('mcp-gateway', `[Ngrok] ${line}`),
          onExit: () => {
            void this.refreshSnapshot();
          },
        });
        this.logManager.append('mcp-gateway', `[Ngrok] Public tunnel active: ${publicUrl}`);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        this.ngrokError = message;
        this.logManager.append('mcp-gateway', `[Ngrok] Error: ${message}`);
      }

      return await this.refreshSnapshot();
    })();

    try {
      return await this.activeNgrokPromise;
    } finally {
      this.activeNgrokPromise = null;
    }
  }

  public async stopGatewayNgrokTunnel(): Promise<DesktopSnapshot> {
    const config = this.configStore.load();
    this.ngrokError = null;
    await this.ngrokController.stopTunnel(config.gateway.httpPort);
    this.logManager.append('mcp-gateway', '[Ngrok] Public tunnel stopped.');
    return await this.refreshSnapshot();
  }

  public shutdownOwnedChildren(): void {
    this.ngrokController.killOwnedChildSync();
    for (const [id, record] of this.children.entries()) {
      this.logManager.append(id, '[Desktop] App quitting: stopping GUI-owned child process...');
      try {
        record.child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.children.clear();
  }

  private resolveTarget(
    id: string,
    config: DesktopConfig
  ): { kind: ServiceKind; bridge?: BridgeProfile } {
    if (id === 'gpt-auto-api' || id === 'mcp-gateway') {
      return { kind: id };
    }
    if (id.startsWith('bridge:')) {
      const bridgeId = id.slice('bridge:'.length);
      const bridge = config.bridges.find((b) => b.id === bridgeId);
      if (!bridge) {
        throw new Error(`Bridge profile "${bridgeId}" not found`);
      }
      return { kind: 'local-mcp-bridge', bridge };
    }
    throw new Error(`Unknown service identifier "${id}"`);
  }
}
