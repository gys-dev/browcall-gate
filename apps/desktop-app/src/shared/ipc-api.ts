import {
  AutoStartDiagnostics,
  BridgeProfile,
  DesktopConfig,
  DesktopSnapshot,
  LogChunkEvent,
} from 'interfaces';

export interface BrowcallDesktopApi {
  getSnapshot: () => Promise<DesktopSnapshot>;
  saveConfig: (config: DesktopConfig) => Promise<DesktopSnapshot>;
  startService: (id: string) => Promise<DesktopSnapshot>;
  stopService: (id: string) => Promise<DesktopSnapshot>;
  restartService: (id: string) => Promise<DesktopSnapshot>;
  startAll: () => Promise<DesktopSnapshot>;
  stopAll: () => Promise<DesktopSnapshot>;
  generateGatewayNgrokUrl: (options?: { regenerate?: boolean }) => Promise<DesktopSnapshot>;
  stopGatewayNgrokTunnel: () => Promise<DesktopSnapshot>;

  upsertBridge: (
    bridge: BridgeProfile,
    options?: { generateConfig?: boolean }
  ) => Promise<DesktopSnapshot>;
  removeBridge: (bridgeId: string) => Promise<DesktopSnapshot>;
  generateBridgeConfig: (bridge: BridgeProfile) => Promise<{ configPath: string; content: string }>;
  readBridgeMcpConfig: (configPath: string) => Promise<{ exists: boolean; content: string }>;
  writeBridgeMcpConfig: (configPath: string, rawJson: string) => Promise<void>;

  syncAutoStart: () => Promise<AutoStartDiagnostics>;
  enableLinuxLinger: () => Promise<{ ok: boolean; message: string }>;
  installCli: () => Promise<DesktopSnapshot>;

  getLogs: (sourceId: string) => Promise<string[]>;
  clearLogs: (sourceId: string) => Promise<void>;
  openLogFolder: () => Promise<void>;

  pickDirectory: () => Promise<string | null>;
  pickFile: (filters?: Array<{ name: string; extensions: string[] }>) => Promise<string | null>;
  copyText: (text: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;

  onSnapshot: (callback: (snapshot: DesktopSnapshot) => void) => () => void;
  onLogChunk: (callback: (event: LogChunkEvent) => void) => () => void;
}
