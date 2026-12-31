import WebSocket from 'ws';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number;
  method: string;
  params?: Record<string, any>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: string | number;
  result?: any;
  error?: {
    code: number;
    message: string;
    data?: any;
  };
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, any>;
  serverName?: string;
}

export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  serverName?: string;
}

export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: Array<{
    name: string;
    description?: string;
    required?: boolean;
  }>;
  serverName?: string;
}

export interface BridgeRegistration {
  type: 'register';
  bridgeId: string;
  workspaceId?: string;
  clientName?: string;
  tools?: McpTool[];
  resources?: McpResource[];
  prompts?: McpPrompt[];
}

export interface GatewayWsMessage {
  type: 'request' | 'response' | 'register' | 'registered' | 'tools_update' | 'refresh_tools' | 'diff_event' | 'ping' | 'pong';
  requestId?: string | number;
  bridgeId?: string;
  connectionId?: string;
  payload?: any;
}

export interface LocalBridgeConnection {
  connectionId: string;
  bridgeId: string;
  workspaceId?: string;
  projectDir?: string;
  projectContext?: string;
  ws: WebSocket;
  connectedAt: Date;
  clientName?: string;
  tools: McpTool[];
  toolsHash?: string;
  resources?: McpResource[];
  prompts?: McpPrompt[];
  lastSeen: Date;
  lastPingAt?: Date;
  lastPongAt?: Date;
  missedPongs?: number;
  latencyMs?: number;
  healthStatus?: 'healthy' | 'degraded' | 'stale';
}

export interface SseSession {
  sessionId: string;
  res: any; // Express Response
  created: Date;
}
