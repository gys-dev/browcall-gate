export interface DiffStats {
  added: number;
  removed: number;
}

export interface DiffEvent {
  eventId: string;
  connectionId: string;
  bridgeId: string;
  workspaceId?: string;
  projectDir: string;
  relativePath: string;
  toolName: string;
  patch: string;
  stats: DiffStats;
  truncated: boolean;
  timestamp: string;
}

export interface DiffFilter {
  workspaceId?: string;
  connectionId?: string;
  bridgeId?: string;
}
