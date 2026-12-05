import React from 'react';
import { ManagedOwner, ServiceStatus } from 'interfaces';

export function formatUptime(uptimeMs?: number): string {
  if (!uptimeMs || uptimeMs < 0) return '—';
  const totalSec = Math.floor(uptimeMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export const StatusBadge: React.FC<{ status: ServiceStatus }> = ({ status }) => {
  const styles: Record<ServiceStatus, string> = {
    running: 'bg-emerald-950/70 border-emerald-700/60 text-emerald-400',
    starting: 'bg-amber-950/70 border-amber-700/60 text-amber-300',
    stopped: 'bg-slate-900 border-slate-700 text-slate-400',
    error: 'bg-rose-950/70 border-rose-700/60 text-rose-400',
  };

  const dotStyles: Record<ServiceStatus, string> = {
    running: 'bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.7)]',
    starting: 'bg-amber-400 animate-pulse',
    stopped: 'bg-slate-600',
    error: 'bg-rose-400',
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono font-semibold uppercase tracking-wider ${styles[status]}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${dotStyles[status]}`} />
      {status}
    </span>
  );
};

export const OwnerBadge: React.FC<{ owner: ManagedOwner }> = ({ owner }) => {
  if (owner === 'stopped') return null;
  const labelMap: Record<ManagedOwner, string> = {
    gui: 'GUI',
    launchd: 'launchd',
    systemd: 'systemd',
    autostart: 'autostart',
    external: 'external',
    stopped: 'stopped',
  };

  return (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700/80 text-[10px] font-mono text-cyan-300 uppercase">
      {labelMap[owner]}
    </span>
  );
};
