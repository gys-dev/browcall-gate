import { contextBridge, ipcRenderer } from 'electron';
import { BridgeProfile, DesktopConfig, DesktopSnapshot, LogChunkEvent } from 'interfaces';
import { BrowcallDesktopApi } from '../shared/ipc-api';

const api: BrowcallDesktopApi = {
  getSnapshot: () => ipcRenderer.invoke('browcall:getSnapshot'),
  saveConfig: (config: DesktopConfig) => ipcRenderer.invoke('browcall:saveConfig', config),
  startService: (id: string) => ipcRenderer.invoke('browcall:startService', id),
  stopService: (id: string) => ipcRenderer.invoke('browcall:stopService', id),
  restartService: (id: string) => ipcRenderer.invoke('browcall:restartService', id),
  startAll: () => ipcRenderer.invoke('browcall:startAll'),
  stopAll: () => ipcRenderer.invoke('browcall:stopAll'),
  generateGatewayNgrokUrl: (options?: { regenerate?: boolean }) =>
    ipcRenderer.invoke('browcall:generateGatewayNgrokUrl', options),
  stopGatewayNgrokTunnel: () => ipcRenderer.invoke('browcall:stopGatewayNgrokTunnel'),

  upsertBridge: (bridge: BridgeProfile, options?: { generateConfig?: boolean }) =>
    ipcRenderer.invoke('browcall:upsertBridge', bridge, options),
  removeBridge: (bridgeId: string) => ipcRenderer.invoke('browcall:removeBridge', bridgeId),
  generateBridgeConfig: (bridge: BridgeProfile) =>
    ipcRenderer.invoke('browcall:generateBridgeConfig', bridge),
  readBridgeMcpConfig: (configPath: string) =>
    ipcRenderer.invoke('browcall:readBridgeMcpConfig', configPath),
  writeBridgeMcpConfig: (configPath: string, rawJson: string) =>
    ipcRenderer.invoke('browcall:writeBridgeMcpConfig', configPath, rawJson),

  syncAutoStart: () => ipcRenderer.invoke('browcall:syncAutoStart'),
  enableLinuxLinger: () => ipcRenderer.invoke('browcall:enableLinuxLinger'),
  installCli: () => ipcRenderer.invoke('browcall:installCli'),

  getLogs: (sourceId: string) => ipcRenderer.invoke('browcall:getLogs', sourceId),
  clearLogs: (sourceId: string) => ipcRenderer.invoke('browcall:clearLogs', sourceId),
  openLogFolder: () => ipcRenderer.invoke('browcall:openLogFolder'),

  pickDirectory: () => ipcRenderer.invoke('browcall:pickDirectory'),
  pickFile: (filters) => ipcRenderer.invoke('browcall:pickFile', filters),
  copyText: (text: string) => ipcRenderer.invoke('browcall:copyText', text),
  openExternal: (url: string) => ipcRenderer.invoke('browcall:openExternal', url),

  onSnapshot: (callback: (snapshot: DesktopSnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: DesktopSnapshot) =>
      callback(snapshot);
    ipcRenderer.on('browcall:snapshot', listener);
    return () => {
      ipcRenderer.removeListener('browcall:snapshot', listener);
    };
  },

  onLogChunk: (callback: (event: LogChunkEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: LogChunkEvent) =>
      callback(payload);
    ipcRenderer.on('browcall:logChunk', listener);
    return () => {
      ipcRenderer.removeListener('browcall:logChunk', listener);
    };
  },
};

contextBridge.exposeInMainWorld('browcall', api);
