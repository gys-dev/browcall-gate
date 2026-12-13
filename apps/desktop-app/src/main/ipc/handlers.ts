import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import { BridgeProfile, DesktopConfig } from 'interfaces';
import { AutoStartManager } from '../services/autostart-manager';
import { BROWCALL_LOGS_DIR, ConfigStore } from '../services/config-store';
import { LogManager } from '../services/log-manager';
import { ServiceSupervisor } from '../services/service-supervisor';

export function registerIpcHandlers(deps: {
  configStore: ConfigStore;
  logManager: LogManager;
  autoStartManager: AutoStartManager;
  supervisor: ServiceSupervisor;
  getWindow: () => BrowserWindow | null;
}) {
  const { configStore, logManager, autoStartManager, supervisor, getWindow } = deps;

  const applyMacLoginItem = (enabled: boolean) => {
    if (process.platform === 'darwin') {
      try {
        app.setLoginItemSettings({
          openAtLogin: enabled,
          args: ['--hidden'],
        });
      } catch {
        // ignore in unsigned/dev edge cases
      }
    }
  };

  const hasAnyAutoStartEnabled = (cfg: DesktopConfig) =>
    cfg.api.autoStart ||
    cfg.gateway.autoStart ||
    cfg.bridges.some((b) => b.enabled && b.autoStart);

  ipcMain.handle('browcall:getSnapshot', async () => {
    return await supervisor.refreshSnapshot();
  });

  ipcMain.handle('browcall:saveConfig', async (_event, nextConfig: DesktopConfig) => {
    const saved = configStore.save(nextConfig);
    autoStartManager.configureDesktopAppAutostart(saved.app.launchAtLogin, applyMacLoginItem);
    if (hasAnyAutoStartEnabled(saved)) {
      await supervisor.ensureCliAvailable(saved);
    }
    autoStartManager.syncAllUnits(saved);
    return await supervisor.refreshSnapshot();
  });

  ipcMain.handle('browcall:startService', async (_event, id: string) => {
    return await supervisor.startService(id);
  });

  ipcMain.handle('browcall:stopService', async (_event, id: string) => {
    return await supervisor.stopService(id);
  });

  ipcMain.handle('browcall:restartService', async (_event, id: string) => {
    return await supervisor.restartService(id);
  });

  ipcMain.handle('browcall:startAll', async () => {
    return await supervisor.startAll();
  });

  ipcMain.handle('browcall:stopAll', async () => {
    return await supervisor.stopAll();
  });

  ipcMain.handle(
    'browcall:generateGatewayNgrokUrl',
    async (_event, options?: { regenerate?: boolean }) => {
      return await supervisor.generateGatewayNgrokUrl(options);
    }
  );

  ipcMain.handle('browcall:stopGatewayNgrokTunnel', async () => {
    return await supervisor.stopGatewayNgrokTunnel();
  });

  ipcMain.handle(
    'browcall:upsertBridge',
    async (_event, bridge: BridgeProfile, options?: { generateConfig?: boolean }) => {
      const current = configStore.load();
      const normalized = configStore.normalizeBridge(bridge, current.gateway.wsPort);
      if (options?.generateConfig) {
        await supervisor.generateBridgeConfig(normalized);
      }
      const saved = configStore.upsertBridge(normalized);
      if (hasAnyAutoStartEnabled(saved)) {
        await supervisor.ensureCliAvailable(saved);
      }
      autoStartManager.syncAllUnits(saved);
      return await supervisor.refreshSnapshot();
    }
  );

  ipcMain.handle('browcall:removeBridge', async (_event, bridgeId: string) => {
    await supervisor.stopService(`bridge:${bridgeId}`);
    const saved = configStore.removeBridge(bridgeId);
    autoStartManager.syncAllUnits(saved);
    return await supervisor.refreshSnapshot();
  });

  ipcMain.handle('browcall:generateBridgeConfig', async (_event, bridge: BridgeProfile) => {
    const current = configStore.load();
    const normalized = configStore.normalizeBridge(bridge, current.gateway.wsPort);
    const configPath = await supervisor.generateBridgeConfig(normalized);
    const read = configStore.readBridgeMcpConfig(configPath);
    return { configPath, content: read.content };
  });

  ipcMain.handle('browcall:readBridgeMcpConfig', async (_event, configPath: string) => {
    return configStore.readBridgeMcpConfig(configPath);
  });

  ipcMain.handle(
    'browcall:writeBridgeMcpConfig',
    async (_event, configPath: string, rawJson: string) => {
      configStore.writeBridgeMcpConfig(configPath, rawJson);
    }
  );

  ipcMain.handle('browcall:syncAutoStart', async () => {
    const config = configStore.load();
    autoStartManager.configureDesktopAppAutostart(config.app.launchAtLogin, applyMacLoginItem);
    if (hasAnyAutoStartEnabled(config)) {
      await supervisor.ensureCliAvailable(config);
    }
    const diagnostics = autoStartManager.syncAllUnits(config);
    await supervisor.refreshSnapshot();
    return diagnostics;
  });

  ipcMain.handle('browcall:installCli', async () => {
    try {
      await supervisor.installCliViaNpm();
    } catch {
      // Error is captured in snapshot.cliInstallState
    }
    return await supervisor.refreshSnapshot();
  });

  ipcMain.handle('browcall:enableLinuxLinger', async () => {
    return autoStartManager.enableLinuxLinger();
  });

  ipcMain.handle('browcall:getLogs', async (_event, sourceId: string) => {
    return logManager.getLogs(sourceId);
  });

  ipcMain.handle('browcall:clearLogs', async (_event, sourceId: string) => {
    logManager.clearLogs(sourceId);
  });

  ipcMain.handle('browcall:openLogFolder', async () => {
    await shell.openPath(BROWCALL_LOGS_DIR);
  });

  ipcMain.handle('browcall:pickDirectory', async () => {
    const win = getWindow();
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
    };
    const res = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle(
    'browcall:pickFile',
    async (_event, filters?: Array<{ name: string; extensions: string[] }>) => {
      const win = getWindow();
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters,
      };
      const res = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      if (res.canceled || res.filePaths.length === 0) return null;
      return res.filePaths[0];
    }
  );

  ipcMain.handle('browcall:copyText', async (_event, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle('browcall:openExternal', async (_event, url: string) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      await shell.openExternal(url);
    }
  });
}
