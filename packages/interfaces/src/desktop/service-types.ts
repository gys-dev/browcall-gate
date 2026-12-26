export type ServiceKind = 'gpt-auto-api' | 'mcp-gateway' | 'local-mcp-bridge';

export type ManagedOwner = 'gui' | 'launchd' | 'systemd' | 'autostart' | 'external' | 'stopped';

export type ServiceStatus = 'running' | 'stopped' | 'starting' | 'error';

export interface ServiceRuntimeState {
  id: string;
  kind: ServiceKind;
  name: string;
  status: ServiceStatus;
  owner: ManagedOwner;
  pid?: number;
  uptimeMs?: number;
  httpPort?: number;
  wsPort?: number;
  lastError?: string;
  autoStartEnabled: boolean;
}

export interface GptApiConnectionSummary {
  id: string;
  tabId?: number;
  host?: string;
  url?: string;
  title?: string;
  workspaceId?: string;
  projectDir?: string;
  readyState: number;
  contextInitialized: boolean;
  inFlightCount: number;
  queuedCount: number;
  turnCount?: number;
  rotationCount?: number;
  lastRotatedAt?: string;
}

export interface GptApiHealthResponse {
  status: 'ok';
  service: 'gpt-auto-api';
  httpPort: number;
  wsPort: number;
  uptimeMs: number;
  startedAt: string;
  activeConnectionsCount: number;
  connections: GptApiConnectionSummary[];
}

export interface GatewayBridgeSummary {
  connectionId?: string;
  bridgeId: string;
  workspaceId?: string;
  clientName?: string;
  connectedAt: string;
  toolsCount?: number;
}

export interface GatewayHealthResponse {
  status: 'ok';
  service: 'mcp-gateway';
  uptimeMs?: number;
  startedAt?: string;
  activeBridgesCount: number;
  bridges: GatewayBridgeSummary[];
}

export interface GatewayToolSummary {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  serverName?: string;
}

export interface GatewayBridgeDetail {
  connectionId: string;
  bridgeId: string;
  workspaceId?: string;
  clientName?: string;
  connectedAt: string;
  tools: GatewayToolSummary[];
}

export interface GatewayBridgesResponse {
  count: number;
  bridges: GatewayBridgeDetail[];
  aggregatedTools: GatewayToolSummary[];
}

export interface BridgeProfile {
  id: string;
  name: string;
  projectDir: string;
  configPath: string;
  workspaceId: string;
  bridgeId: string;
  clientName: string;
  gatewayUrl: string;
  enabled: boolean;
  autoStart: boolean;
}

export interface ApiServiceConfig {
  httpPort: number;
  wsPort: number;
  nodeEnv: string;
  envFile?: string;
  autoStart: boolean;
}

export interface GatewayServiceConfig {
  httpPort: number;
  wsPort: number;
  ngrokEnabled: boolean;
  ngrokAuthtoken?: string;
  autoStart: boolean;
}

export interface DesktopAppPreferences {
  launchAtLogin: boolean;
  minimizeToTray: boolean;
  startMinimized: boolean;
}

export interface DesktopConfig {
  cliPathOverride?: string;
  nodePathOverride?: string;
  api: ApiServiceConfig;
  gateway: GatewayServiceConfig;
  bridges: BridgeProfile[];
  app: DesktopAppPreferences;
}

export interface AutoStartUnitInfo {
  id: string;
  kind: ServiceKind;
  label: string;
  unitPath: string;
  installed: boolean;
  enabled: boolean;
  active: boolean;
  pid?: number;
  mechanism: 'launchd' | 'systemd' | 'xdg-autostart';
}

export interface AutoStartDiagnostics {
  platform: string;
  mechanism: 'launchd' | 'systemd' | 'xdg-autostart' | 'unsupported';
  systemdAvailable?: boolean;
  lingerEnabled?: boolean;
  appLaunchAtLogin: boolean;
  units: AutoStartUnitInfo[];
}

export interface CliResolutionInfo {
  cliPath: string | null;
  cliSource: 'override' | 'bundled' | 'workspace' | 'npm' | 'global' | 'missing';
  cliVersion?: string | null;
  nodePath: string | null;
  npmPath: string | null;
  enrichedPath: string;
  cliExists: boolean;
  nodeExists: boolean;
  npmExists: boolean;
}

export interface CliInstallState {
  status: 'idle' | 'installing' | 'installed' | 'error';
  packageName: string;
  installDir: string;
  message?: string;
  lastError?: string;
  updatedAt?: string;
}

export interface LogChunkEvent {
  sourceId: string;
  lines: string[];
}

export interface DesktopSnapshot {
  config: DesktopConfig;
  services: ServiceRuntimeState[];
  apiHealth: GptApiHealthResponse | null;
  gatewayHealth: GatewayHealthResponse | null;
  gatewayBridges: GatewayBridgesResponse | null;
  ngrokUrl: string | null;
  ngrokError?: string | null;
  autostart: AutoStartDiagnostics;
  cliInfo: CliResolutionInfo;
  cliInstallState: CliInstallState;
  updatedAt: string;
}
