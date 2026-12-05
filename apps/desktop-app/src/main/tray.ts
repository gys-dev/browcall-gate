import { Menu, Tray, nativeImage } from 'electron';
import { DesktopSnapshot } from 'interfaces';

const TRAY_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">
  <rect x="1.5" y="1.5" width="15" height="15" rx="4" fill="#0f172a" stroke="#06b6d4" stroke-width="1.5"/>
  <circle cx="6.5" cy="9" r="2.2" fill="#10b981"/>
  <circle cx="11.8" cy="6.5" r="1.6" fill="#06b6d4"/>
  <circle cx="11.8" cy="11.5" r="1.6" fill="#06b6d4"/>
</svg>
`.trim();

export class TrayManager {
  private tray: Tray | null = null;

  constructor(
    private readonly callbacks: {
      onShowWindow: () => void;
      onStartAll: () => void;
      onStopAll: () => void;
      onToggleService: (id: string, currentlyRunning: boolean) => void;
      onQuit: () => void;
    }
  ) {}

  public init(): Tray {
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(TRAY_SVG).toString('base64')}`;
    const icon = nativeImage.createFromDataURL(dataUrl).resize({ width: 18, height: 18 });
    this.tray = new Tray(icon);
    this.tray.setToolTip('Browcall Desktop — Service & Bridge Manager');
    this.tray.on('click', () => {
      this.callbacks.onShowWindow();
    });
    this.updateMenu(null);
    return this.tray;
  }

  public updateMenu(snapshot: DesktopSnapshot | null): void {
    if (!this.tray) return;

    const services = snapshot?.services || [];
    const api = services.find((s) => s.id === 'gpt-auto-api');
    const gw = services.find((s) => s.id === 'mcp-gateway');
    const bridges = services.filter((s) => s.kind === 'local-mcp-bridge');
    const runningBridges = bridges.filter((b) => b.status === 'running').length;

    const statusLine = snapshot
      ? `API: ${api?.status === 'running' ? 'ON' : 'OFF'} • GW: ${gw?.status === 'running' ? 'ON' : 'OFF'} • Bridges: ${runningBridges}/${bridges.length}`
      : 'Browcall Desktop';

    this.tray.setToolTip(`Browcall — ${statusLine}`);

    const serviceItems = services.map((s) => ({
      label: `${s.status === 'running' ? '●' : '○'} ${s.name} (${s.status === 'running' ? 'Stop' : 'Start'})`,
      click: () => this.callbacks.onToggleService(s.id, s.status === 'running'),
    }));

    const menu = Menu.buildFromTemplate([
      { label: statusLine, enabled: false },
      { type: 'separator' },
      {
        label: 'Open Browcall Dashboard',
        click: () => this.callbacks.onShowWindow(),
      },
      { type: 'separator' },
      {
        label: 'Start All Services',
        click: () => this.callbacks.onStartAll(),
      },
      {
        label: 'Stop All Services',
        click: () => this.callbacks.onStopAll(),
      },
      ...(serviceItems.length > 0
        ? [
            { type: 'separator' as const },
            {
              label: 'Services & Bridges',
              submenu: serviceItems,
            },
          ]
        : []),
      { type: 'separator' },
      {
        label: 'Quit Browcall Desktop',
        click: () => this.callbacks.onQuit(),
      },
    ]);

    this.tray.setContextMenu(menu);
  }

  public destroy(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
