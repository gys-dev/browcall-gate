import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, execSync } from 'child_process';
import {
  AutoStartDiagnostics,
  AutoStartUnitInfo,
  BridgeProfile,
  DesktopConfig,
  ServiceKind,
} from 'interfaces';
import { BROWCALL_BIN_DIR, BROWCALL_LOGS_DIR } from './config-store';
import { buildCliCommandArgs, resolveInterfaceCli } from './cli-locator';

export interface UnitCommandSpec {
  id: string;
  kind: ServiceKind;
  label: string;
  cliArgs: string[];
  logPath: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function quoteSystemdArg(arg: string): string {
  if (/^[a-zA-Z0-9._:/=-]+$/.test(arg)) return arg;
  return `"${arg.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function buildLaunchdPlistXml(params: {
  label: string;
  programArgs: string[];
  env: Record<string, string>;
  logPath: string;
  workingDirectory: string;
}): string {
  const argsXml = params.programArgs
    .map((a) => `      <string>${escapeXml(a)}</string>`)
    .join('\n');
  const envEntries = Object.entries(params.env)
    .map(([k, v]) => `      <key>${escapeXml(k)}</key>\n      <string>${escapeXml(v)}</string>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(params.label)}</string>
  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(params.workingDirectory)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envEntries}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${escapeXml(params.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(params.logPath)}</string>
</dict>
</plist>
`;
}

export function buildSystemdUserUnit(params: {
  description: string;
  programArgs: string[];
  env: Record<string, string>;
  logPath: string;
  workingDirectory: string;
}): string {
  const execStart = params.programArgs.map(quoteSystemdArg).join(' ');
  const envLines = Object.entries(params.env)
    .map(([k, v]) => `Environment=${quoteSystemdArg(`${k}=${v}`)}`)
    .join('\n');

  return `[Unit]
Description=${params.description}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${params.workingDirectory}
ExecStart=${execStart}
${envLines}
Restart=on-failure
RestartSec=3
StandardOutput=append:${params.logPath}
StandardError=append:${params.logPath}

[Install]
WantedBy=default.target
`;
}

export function buildDesktopAutostartEntry(params: {
  name: string;
  execCommand: string;
  comment: string;
}): string {
  return `[Desktop Entry]
Type=Application
Name=${params.name}
Comment=${params.comment}
Exec=${params.execCommand}
Terminal=false
Hidden=false
X-GNOME-Autostart-enabled=true
`;
}

export function buildServiceCliArgs(
  kind: ServiceKind,
  config: DesktopConfig,
  bridge?: BridgeProfile,
  options?: { includeNgrok?: boolean }
): string[] {
  if (kind === 'gpt-auto-api') {
    const args = [
      'start',
      '--api',
      '--no-kill-others',
      '--no-ngrok',
      '--port-api',
      String(config.api.httpPort),
      '--port-api-ws',
      String(config.api.wsPort),
    ];
    if (config.api.envFile) {
      args.push('--env-file', config.api.envFile);
    }
    return args;
  }

  if (kind === 'mcp-gateway') {
    const args = [
      'start',
      '--gateway',
      '--no-kill-others',
      '--port-gateway',
      String(config.gateway.httpPort),
      '--port-ws',
      String(config.gateway.wsPort),
    ];
    if (options?.includeNgrok !== false && config.gateway.ngrokEnabled) {
      args.push('--ngrok');
      if (config.gateway.ngrokAuthtoken) {
        args.push('--ngrok-authtoken', config.gateway.ngrokAuthtoken);
      }
    } else {
      args.push('--no-ngrok');
    }
    return args;
  }

  if (!bridge) {
    throw new Error('Bridge profile is required for local-mcp-bridge CLI args');
  }

  return [
    'start',
    '--bridge',
    '--no-kill-others',
    '--no-ngrok',
    '--project-dir',
    bridge.projectDir,
    '--config',
    bridge.configPath,
    '--workspace-id',
    bridge.workspaceId,
    '--bridge-id',
    bridge.bridgeId,
    '--client-name',
    bridge.clientName,
    '--gateway-url',
    bridge.gatewayUrl || `ws://localhost:${config.gateway.wsPort}`,
  ];
}

export class AutoStartManager {
  private readonly platform: NodeJS.Platform;
  private readonly homeDir: string;

  constructor(
    platform: NodeJS.Platform = process.platform,
    homeDir: string = os.homedir()
  ) {
    this.platform = platform;
    this.homeDir = homeDir;
  }

  private getLaunchAgentsDir(): string {
    return path.join(this.homeDir, 'Library', 'LaunchAgents');
  }

  private getSystemdUserDir(): string {
    return path.join(this.homeDir, '.config', 'systemd', 'user');
  }

  private getXdgAutostartDir(): string {
    return path.join(this.homeDir, '.config', 'autostart');
  }

  public isSystemdUserAvailable(): boolean {
    if (this.platform !== 'linux') return false;
    try {
      execFileSync('systemctl', ['--user', 'show-environment'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return true;
    } catch {
      return false;
    }
  }

  public isLingerEnabled(): boolean | undefined {
    if (this.platform !== 'linux') return undefined;
    try {
      const username = os.userInfo().username;
      const out = execFileSync('loginctl', ['show-user', username, '-p', 'Linger'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      return out.toLowerCase().includes('linger=yes');
    } catch {
      return undefined;
    }
  }

  private getUnitSpecs(config: DesktopConfig): Array<UnitCommandSpec & { wantedEnabled: boolean; workingDir: string }> {
    const specs: Array<UnitCommandSpec & { wantedEnabled: boolean; workingDir: string }> = [
      {
        id: 'gpt-auto-api',
        kind: 'gpt-auto-api',
        label: this.platform === 'darwin' ? 'com.browcall.gpt-auto-api' : 'browcall-gpt-auto-api',
        cliArgs: buildServiceCliArgs('gpt-auto-api', config),
        logPath: path.join(BROWCALL_LOGS_DIR, 'gpt-auto-api.log'),
        wantedEnabled: config.api.autoStart,
        workingDir: this.homeDir,
      },
      {
        id: 'mcp-gateway',
        kind: 'mcp-gateway',
        label: this.platform === 'darwin' ? 'com.browcall.mcp-gateway' : 'browcall-mcp-gateway',
        cliArgs: buildServiceCliArgs('mcp-gateway', config),
        logPath: path.join(BROWCALL_LOGS_DIR, 'mcp-gateway.log'),
        wantedEnabled: config.gateway.autoStart,
        workingDir: this.homeDir,
      },
    ];

    for (const bridge of config.bridges) {
      const safeId = bridge.id.replace(/[^a-zA-Z0-9._-]/g, '_');
      specs.push({
        id: `bridge:${bridge.id}`,
        kind: 'local-mcp-bridge',
        label:
          this.platform === 'darwin'
            ? `com.browcall.bridge.${safeId}`
            : `browcall-bridge-${safeId}`,
        cliArgs: buildServiceCliArgs('local-mcp-bridge', config, bridge),
        logPath: path.join(BROWCALL_LOGS_DIR, `bridge_${safeId}.log`),
        wantedEnabled: bridge.enabled && bridge.autoStart,
        workingDir: fs.existsSync(bridge.projectDir) ? bridge.projectDir : this.homeDir,
      });
    }

    return specs;
  }

  private getUnitPath(label: string): string {
    if (this.platform === 'darwin') {
      return path.join(this.getLaunchAgentsDir(), `${label}.plist`);
    }
    if (this.isSystemdUserAvailable()) {
      return path.join(this.getSystemdUserDir(), `${label}.service`);
    }
    return path.join(this.getXdgAutostartDir(), `${label}.desktop`);
  }

  public getDiagnostics(config: DesktopConfig, appLaunchAtLogin = false): AutoStartDiagnostics {
    if (this.platform !== 'darwin' && this.platform !== 'linux') {
      return {
        platform: this.platform,
        mechanism: 'unsupported',
        appLaunchAtLogin: false,
        units: [],
      };
    }

    const systemdAvail = this.platform === 'linux' ? this.isSystemdUserAvailable() : undefined;
    const mechanism: AutoStartDiagnostics['mechanism'] =
      this.platform === 'darwin'
        ? 'launchd'
        : systemdAvail
          ? 'systemd'
          : 'xdg-autostart';

    const specs = this.getUnitSpecs(config);
    const units: AutoStartUnitInfo[] = specs.map((spec) => {
      const unitPath = this.getUnitPath(spec.label);
      const installed = fs.existsSync(unitPath);
      const status = this.inspectUnitStatus(spec.label, mechanism, installed);

      return {
        id: spec.id,
        kind: spec.kind,
        label: spec.label,
        unitPath,
        installed,
        enabled: status.enabled,
        active: status.active,
        pid: status.pid,
        mechanism,
      };
    });

    return {
      platform: this.platform,
      mechanism,
      systemdAvailable: systemdAvail,
      lingerEnabled: this.isLingerEnabled(),
      appLaunchAtLogin,
      units,
    };
  }

  private inspectUnitStatus(
    label: string,
    mechanism: 'launchd' | 'systemd' | 'xdg-autostart',
    installed: boolean
  ): { enabled: boolean; active: boolean; pid?: number } {
    if (mechanism === 'launchd') {
      if (!installed) return { enabled: false, active: false };
      try {
        const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
        const out = execFileSync('launchctl', ['print', `gui/${uid}/${label}`], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const pidMatch = out.match(/\bpid = (\d+)/);
        const stateRunning = /state = running/i.test(out);
        return {
          enabled: true,
          active: stateRunning || Boolean(pidMatch),
          pid: pidMatch ? Number(pidMatch[1]) : undefined,
        };
      } catch {
        return { enabled: installed, active: false };
      }
    }

    if (mechanism === 'systemd') {
      if (!installed) return { enabled: false, active: false };
      try {
        const out = execFileSync(
          'systemctl',
          ['--user', 'show', `${label}.service`, '--property=UnitFileState,ActiveState,MainPID'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
        const active = /ActiveState=active/i.test(out);
        const enabled = /UnitFileState=enabled/i.test(out);
        const pidMatch = out.match(/MainPID=(\d+)/);
        const pid = pidMatch ? Number(pidMatch[1]) : 0;
        return {
          enabled,
          active,
          pid: pid > 0 ? pid : undefined,
        };
      } catch {
        return { enabled: false, active: false };
      }
    }

    return { enabled: installed, active: false };
  }

  public syncAllUnits(config: DesktopConfig): AutoStartDiagnostics {
    const cliInfo = resolveInterfaceCli(config.cliPathOverride, config.nodePathOverride);
    const specs = this.getUnitSpecs(config);
    const activeLabels = new Set(specs.map((s) => s.label));

    // Clean up orphaned bridge units removed from config
    this.cleanupOrphanedUnits(activeLabels);

    for (const spec of specs) {
      if (spec.wantedEnabled) {
        this.installAndEnableUnit(spec, cliInfo);
      } else {
        this.disableAndRemoveUnit(spec.label);
      }
    }

    return this.getDiagnostics(config, config.app.launchAtLogin);
  }

  public installAndEnableUnit(
    spec: UnitCommandSpec & { workingDir: string },
    cliInfoInput?: ReturnType<typeof resolveInterfaceCli>
  ): void {
    const cliInfo = cliInfoInput;
    if (!cliInfo?.cliPath) {
      throw new Error('Cannot install auto-start unit: interface-cli could not be resolved');
    }

    const { command, args, extraEnv } = buildCliCommandArgs(cliInfo, spec.cliArgs);
    const programArgs = [command, ...args];
    const env: Record<string, string> = {
      HOME: this.homeDir,
      ...extraEnv,
    };

    fs.mkdirSync(BROWCALL_LOGS_DIR, { recursive: true });

    if (this.platform === 'darwin') {
      const dir = this.getLaunchAgentsDir();
      fs.mkdirSync(dir, { recursive: true });
      const unitPath = path.join(dir, `${spec.label}.plist`);
      const xml = buildLaunchdPlistXml({
        label: spec.label,
        programArgs,
        env,
        logPath: spec.logPath,
        workingDirectory: spec.workingDir,
      });
      fs.writeFileSync(unitPath, xml, 'utf8');

      const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}/${spec.label}`], { stdio: 'ignore' });
      } catch {
        // ignore if not currently loaded
      }
      try {
        execFileSync('launchctl', ['bootstrap', `gui/${uid}`, unitPath], { stdio: 'pipe' });
      } catch {
        execFileSync('launchctl', ['load', '-w', unitPath], { stdio: 'pipe' });
      }
      return;
    }

    if (this.platform === 'linux') {
      if (this.isSystemdUserAvailable()) {
        const dir = this.getSystemdUserDir();
        fs.mkdirSync(dir, { recursive: true });
        const unitPath = path.join(dir, `${spec.label}.service`);
        const unitText = buildSystemdUserUnit({
          description: `Browcall Service (${spec.id})`,
          programArgs,
          env,
          logPath: spec.logPath,
          workingDirectory: spec.workingDir,
        });
        fs.writeFileSync(unitPath, unitText, 'utf8');
        execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'pipe' });
        execFileSync('systemctl', ['--user', 'enable', '--now', `${spec.label}.service`], {
          stdio: 'pipe',
        });
      } else {
        const binDir = BROWCALL_BIN_DIR;
        const autostartDir = this.getXdgAutostartDir();
        fs.mkdirSync(binDir, { recursive: true });
        fs.mkdirSync(autostartDir, { recursive: true });
        const scriptPath = path.join(binDir, `${spec.label}.sh`);
        const cmdLine = programArgs.map(quoteSystemdArg).join(' ');
        const envExports = Object.entries(env)
          .map(([k, v]) => `export ${k}=${quoteSystemdArg(v)}`)
          .join('\n');
        fs.writeFileSync(
          scriptPath,
          `#!/usr/bin/env bash\n${envExports}\ncd ${quoteSystemdArg(spec.workingDir)}\nexec ${cmdLine} >> ${quoteSystemdArg(spec.logPath)} 2>&1\n`,
          { mode: 0o755 }
        );
        const desktopPath = path.join(autostartDir, `${spec.label}.desktop`);
        fs.writeFileSync(
          desktopPath,
          buildDesktopAutostartEntry({
            name: `Browcall (${spec.id})`,
            execCommand: scriptPath,
            comment: `Auto-start Browcall ${spec.id}`,
          }),
          'utf8'
        );
      }
    }
  }

  public disableAndRemoveUnit(label: string): void {
    if (this.platform === 'darwin') {
      const unitPath = path.join(this.getLaunchAgentsDir(), `${label}.plist`);
      const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'ignore' });
      } catch {
        try {
          if (fs.existsSync(unitPath)) {
            execFileSync('launchctl', ['unload', '-w', unitPath], { stdio: 'ignore' });
          }
        } catch {
          // ignore
        }
      }
      if (fs.existsSync(unitPath)) {
        fs.unlinkSync(unitPath);
      }
      return;
    }

    if (this.platform === 'linux') {
      const unitPath = path.join(this.getSystemdUserDir(), `${label}.service`);
      if (this.isSystemdUserAvailable()) {
        try {
          execFileSync('systemctl', ['--user', 'disable', '--now', `${label}.service`], {
            stdio: 'ignore',
          });
        } catch {
          // ignore
        }
        if (fs.existsSync(unitPath)) {
          fs.unlinkSync(unitPath);
        }
        try {
          execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
        } catch {
          // ignore
        }
      }
      const desktopPath = path.join(this.getXdgAutostartDir(), `${label}.desktop`);
      if (fs.existsSync(desktopPath)) {
        fs.unlinkSync(desktopPath);
      }
      const scriptPath = path.join(BROWCALL_BIN_DIR, `${label}.sh`);
      if (fs.existsSync(scriptPath)) {
        fs.unlinkSync(scriptPath);
      }
    }
  }

  public startUnit(label: string): boolean {
    if (this.platform === 'darwin') {
      const unitPath = path.join(this.getLaunchAgentsDir(), `${label}.plist`);
      if (!fs.existsSync(unitPath)) return false;
      const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
      try {
        execFileSync('launchctl', ['kickstart', '-k', `gui/${uid}/${label}`], { stdio: 'pipe' });
        return true;
      } catch {
        try {
          execFileSync('launchctl', ['bootstrap', `gui/${uid}`, unitPath], { stdio: 'pipe' });
          return true;
        } catch {
          return false;
        }
      }
    }
    if (this.platform === 'linux' && this.isSystemdUserAvailable()) {
      try {
        execFileSync('systemctl', ['--user', 'start', `${label}.service`], { stdio: 'pipe' });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  public stopUnit(label: string): boolean {
    if (this.platform === 'darwin') {
      const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
      try {
        execFileSync('launchctl', ['kill', 'SIGTERM', `gui/${uid}/${label}`], { stdio: 'pipe' });
        return true;
      } catch {
        try {
          execFileSync('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'pipe' });
          return true;
        } catch {
          return false;
        }
      }
    }
    if (this.platform === 'linux' && this.isSystemdUserAvailable()) {
      try {
        execFileSync('systemctl', ['--user', 'stop', `${label}.service`], { stdio: 'pipe' });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  public restartUnit(label: string): boolean {
    if (this.platform === 'darwin') {
      return this.startUnit(label);
    }
    if (this.platform === 'linux' && this.isSystemdUserAvailable()) {
      try {
        execFileSync('systemctl', ['--user', 'restart', `${label}.service`], { stdio: 'pipe' });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  public configureDesktopAppAutostart(
    enabled: boolean,
    setMacLoginItem?: (enabled: boolean) => void
  ): void {
    if (this.platform === 'darwin') {
      setMacLoginItem?.(enabled);
      return;
    }

    if (this.platform === 'linux') {
      const desktopPath = path.join(this.getXdgAutostartDir(), 'browcall-desktop.desktop');
      if (enabled) {
        fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
        const appBinary = process.env.APPIMAGE || process.execPath;
        const execCmd = `${quoteSystemdArg(appBinary)} --hidden`;
        fs.writeFileSync(
          desktopPath,
          buildDesktopAutostartEntry({
            name: 'Browcall Desktop',
            execCommand: execCmd,
            comment: 'Browcall Service & MCP Bridge Control Center',
          }),
          'utf8'
        );
      } else if (fs.existsSync(desktopPath)) {
        fs.unlinkSync(desktopPath);
      }
    }
  }

  public enableLinuxLinger(): { ok: boolean; message: string } {
    if (this.platform !== 'linux') {
      return { ok: false, message: 'Linger is only applicable on Linux.' };
    }
    try {
      const username = os.userInfo().username;
      execSync(`loginctl enable-linger ${username}`, { stdio: 'pipe' });
      return { ok: true, message: `Enabled linger for ${username}.` };
    } catch (err: any) {
      return {
        ok: false,
        message: err?.message || 'Failed to enable linger. Run `sudo loginctl enable-linger $USER` manually.',
      };
    }
  }

  private cleanupOrphanedUnits(activeLabels: Set<string>): void {
    if (this.platform === 'darwin') {
      const dir = this.getLaunchAgentsDir();
      if (!fs.existsSync(dir)) return;
      for (const file of fs.readdirSync(dir)) {
        if (file.startsWith('com.browcall.') && file.endsWith('.plist')) {
          const label = file.slice(0, -'.plist'.length);
          if (!activeLabels.has(label)) {
            this.disableAndRemoveUnit(label);
          }
        }
      }
      return;
    }

    if (this.platform === 'linux') {
      const dir = this.getSystemdUserDir();
      if (fs.existsSync(dir)) {
        for (const file of fs.readdirSync(dir)) {
          if (file.startsWith('browcall-') && file.endsWith('.service')) {
            const label = file.slice(0, -'.service'.length);
            if (!activeLabels.has(label)) {
              this.disableAndRemoveUnit(label);
            }
          }
        }
      }
      const xdgDir = this.getXdgAutostartDir();
      if (fs.existsSync(xdgDir)) {
        for (const file of fs.readdirSync(xdgDir)) {
          if (
            file.startsWith('browcall-') &&
            file !== 'browcall-desktop.desktop' &&
            file.endsWith('.desktop')
          ) {
            const label = file.slice(0, -'.desktop'.length);
            if (!activeLabels.has(label)) {
              this.disableAndRemoveUnit(label);
            }
          }
        }
      }
    }
  }
}
