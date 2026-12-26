import { ConnectState } from "./interface";

export const STATUS_COLORS: Record<ConnectState, string> = {
    connected: '#10b981',
    connecting: '#f59e0b',
    error: '#ef4444',
    disconnected: '#64748b',
};

const OVERLAY_ID = 'contentAppStatus';
const STYLE_LINK_ID = 'browcall-hud-style';

function buildOverlayMarkup(): string {
    return `
        <div class="browcall-hud">
            <div class="hud-header">
                <div class="hud-title-wrap">
                    <span class="hud-dot" id="hudStatusDot"></span>
                    <span class="hud-title">Browcall</span>
                </div>
                <span class="hud-status-badge" id="statusColumn">DISCONNECTED</span>
            </div>
            <div class="hud-divider"></div>
            <div class="hud-metrics">
                <div class="hud-chip">
                    <span class="hud-chip-label">PORT</span>
                    <span class="hud-chip-value" id="portValue">0</span>
                </div>
                <div class="hud-chip">
                    <span class="hud-chip-label">WS</span>
                    <span class="hud-chip-value" id="sockValue">0</span>
                </div>
            </div>
            <div class="hud-chip hud-workspace-chip hud-workspace-auto" id="hudWorkspaceChip" title="Waiting for workspace auto-assignment">
                <span class="hud-chip-label">WORKSPACE</span>
                <span class="hud-chip-value hud-workspace-value" id="workspaceValue">AUTO</span>
            </div>
            <div class="hud-occupied-badge hud-hidden" id="hudOccupiedBadge">
                <span class="hud-occupied-dot"></span>
                <span id="hudOccupiedLabel">TASK RUNNING</span>
            </div>
        </div>
    `;
}

/**
 * Ensures the Browcall HUD stylesheet and #contentAppStatus element exist
 * once in the DOM, surviving SPA body hydration and reconnects.
 */
export function ensureStatusOverlay(): HTMLElement | null {
    if (typeof document === 'undefined') return null;

    const existing = document.getElementById(OVERLAY_ID);
    if (existing) {
        return existing;
    }

    const mountTarget = document.documentElement || document.body;
    if (!mountTarget) return null;

    if (document.head && !document.getElementById(STYLE_LINK_ID)) {
        const link = document.createElement('link');
        link.id = STYLE_LINK_ID;
        link.rel = 'stylesheet';
        link.type = 'text/css';
        if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
            link.href = chrome.runtime.getURL('./assets/inject-style.css');
        }
        document.head.appendChild(link);
    }

    const insertedDom = document.createElement('div');
    insertedDom.id = OVERLAY_ID;
    insertedDom.style.display = 'none';
    insertedDom.setAttribute('aria-hidden', 'true');
    insertedDom.innerHTML = buildOverlayMarkup();
    mountTarget.appendChild(insertedDom);
    return insertedDom;
}

export function showOverlay(showStatus: boolean) {
    const overlay = showStatus
        ? ensureStatusOverlay()
        : document.getElementById(OVERLAY_ID);

    if (!overlay) {
        return;
    }

    if (showStatus) {
        overlay.style.display = 'block';
        overlay.setAttribute('aria-hidden', 'false');
    } else {
        overlay.style.display = 'none';
        overlay.setAttribute('aria-hidden', 'true');
    }
}

export function updateCellValue(
    container: HTMLElement,
    id: string,
    value: string | number
) {
    const el = container.querySelector<HTMLElement>(`#${id}`);
    if (!el) return;

    el.textContent = String(value);
}

export function updateStatus(
    container: HTMLElement | null,
    port: number,
    socket: number,
    status: ConnectState
) {
    const target =
        container ||
        (status === 'connected' ? ensureStatusOverlay() : document.getElementById(OVERLAY_ID));
    if (!target) return;

    const color = STATUS_COLORS[status] || STATUS_COLORS.disconnected;

    const hudCard = target.querySelector<HTMLElement>('.browcall-hud') || target;
    hudCard.style.borderColor = color;

    const dot = target.querySelector<HTMLElement>('#hudStatusDot') || target.querySelector<HTMLElement>('.hud-dot');
    if (dot) {
        dot.style.backgroundColor = color;
        if (status === 'connected') {
            dot.classList.add('hud-dot--pulse');
        } else {
            dot.classList.remove('hud-dot--pulse');
        }
    }

    updateCellValue(target, 'portValue', port);
    updateCellValue(target, 'sockValue', socket);
    updateCellValue(target, 'statusColumn', status.toUpperCase());
}

export function updateWorkspace(
    workspaceId?: string,
    projectDir?: string,
    container?: HTMLElement | null
) {
    const target = container || document.getElementById(OVERLAY_ID);
    if (!target) return;

    const normalizedWs = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    const normalizedDir = typeof projectDir === 'string' ? projectDir.trim() : '';
    const chip = target.querySelector<HTMLElement>('#hudWorkspaceChip');
    const valueEl = target.querySelector<HTMLElement>('#workspaceValue');

    if (valueEl) {
        valueEl.textContent = normalizedWs || 'AUTO';
    }

    if (chip) {
        if (normalizedWs) {
            chip.classList.remove('hud-workspace-auto');
            chip.classList.add('hud-workspace-bound');
            chip.title = normalizedDir
                ? `Workspace: ${normalizedWs}\nPath: ${normalizedDir}`
                : `Workspace: ${normalizedWs}`;
        } else {
            chip.classList.remove('hud-workspace-bound');
            chip.classList.add('hud-workspace-auto');
            chip.title = 'Waiting for workspace auto-assignment';
        }
    }
}

export function setOccupied(occupied: boolean, label = 'TASK RUNNING') {
    const badge = document.getElementById('hudOccupiedBadge');
    if (!badge) return;

    const labelEl = document.getElementById('hudOccupiedLabel') || badge.querySelector('span:last-child');
    if (labelEl) {
        labelEl.textContent = label;
    }

    if (occupied) {
        badge.classList.remove('hud-hidden');
    } else {
        badge.classList.add('hud-hidden');
    }
}
