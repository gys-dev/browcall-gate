import * as path from 'path';
import { app, BrowserWindow } from 'electron';
import { registerIpcHandlers } from './ipc/handlers';
import { AutoStartManager } from './services/autostart-manager';
import { ConfigStore } from './services/config-store';
import { LogManager } from './services/log-manager';
import { ServiceSupervisor } from './services/service-supervisor';
import { TrayManager } from './tray';

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;

const startHidden = process.argv.includes('--hidden');
const isDevMode = process.env.BROWCALL_DEV === '1';

const gotLock = isDevMode ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

const configStore = new ConfigStore();
const logManager = new LogManager();
const autoStartManager = new AutoStartManager();
const supervisor = new ServiceSupervisor(configStore, logManager, autoStartManager);

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(false);
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  supervisor.setPollCadence(2500);
}

function createMainWindow(hidden = false) {
  const preloadPath = path.join(__dirname, 'preload.js');
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: !hidden,
    backgroundColor: '#020617',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    title: 'Browcall Desktop',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[Desktop Main] Failed to load ${validatedURL}: (${errorCode}) ${errorDescription}`);
  });

  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
    if (isDevMode) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    void mainWindow.loadFile(path.join(__dirname, 'renderer/index.html'));
  }

  mainWindow.on('close', (event) => {
    const config = configStore.load();
    if (!isQuitting && config.app.minimizeToTray) {
      event.preventDefault();
      mainWindow?.hide();
      supervisor.setPollCadence(10000);
    }
  });

  mainWindow.on('show', () => {
    supervisor.setPollCadence(2500);
    void supervisor.refreshSnapshot();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  showMainWindow();
});

app.on('before-quit', () => {
  isQuitting = true;
  supervisor.stopPolling();
  supervisor.shutdownOwnedChildren();
});

app.on('window-all-closed', () => {
  const config = configStore.load();
  if (!config.app.minimizeToTray && process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  showMainWindow();
});

void app.whenReady().then(() => {
  const config = configStore.load();

  const trayManager = new TrayManager({
    onShowWindow: () => showMainWindow(),
    onStartAll: () => {
      void supervisor.startAll();
    },
    onStopAll: () => {
      void supervisor.stopAll();
    },
    onToggleService: (id, running) => {
      void (running ? supervisor.stopService(id) : supervisor.startService(id));
    },
    onQuit: () => {
      isQuitting = true;
      trayManager.destroy();
      app.quit();
    },
  });
  trayManager.init();

  registerIpcHandlers({
    configStore,
    logManager,
    autoStartManager,
    supervisor,
    getWindow: () => mainWindow,
  });

  supervisor.onSnapshot((snapshot) => {
    trayManager.updateMenu(snapshot);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('browcall:snapshot', snapshot);
    }
  });

  logManager.onChunk((chunk) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('browcall:logChunk', chunk);
    }
  });

  const shouldHideOnBoot = startHidden || config.app.startMinimized;
  createMainWindow(shouldHideOnBoot);
  supervisor.startPolling(shouldHideOnBoot ? 10000 : 2500);
});
