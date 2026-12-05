import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Pause, Play, Search, Trash2 } from 'lucide-react';
import { DesktopSnapshot } from 'interfaces';

interface LogsViewProps {
  snapshot: DesktopSnapshot;
  selectedSourceId: string;
  onSelectSourceId: (id: string) => void;
}

export const LogsView: React.FC<LogsViewProps> = ({
  snapshot,
  selectedSourceId,
  onSelectSourceId,
}) => {
  const [lines, setLines] = useState<string[]>([]);
  const [filterText, setFilterText] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const sources = useMemo(() => {
    return [
      { id: 'gpt-auto-api', label: 'gpt-auto-api' },
      { id: 'mcp-gateway', label: 'mcp-gateway' },
      { id: 'cli-installer', label: 'cli-installer' },
      ...snapshot.config.bridges.map((b) => ({
        id: `bridge:${b.id}`,
        label: `bridge: ${b.clientName || b.workspaceId}`,
      })),
    ];
  }, [snapshot.config.bridges]);

  useEffect(() => {
    let active = true;
    void window.browcall.getLogs(selectedSourceId).then((initial) => {
      if (active) setLines(initial);
    });

    const unsub = window.browcall.onLogChunk((chunk) => {
      if (chunk.sourceId === selectedSourceId) {
        setLines((prev) => {
          const next = prev.concat(chunk.lines);
          return next.length > 1000 ? next.slice(-1000) : next;
        });
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [selectedSourceId]);

  useEffect(() => {
    if (autoScroll) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [lines, autoScroll]);

  const filteredLines = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((l) => l.toLowerCase().includes(q));
  }, [lines, filterText]);

  const handleClear = async () => {
    await window.browcall.clearLogs(selectedSourceId);
    setLines([]);
  };

  return (
    <div className="flex flex-col h-[calc(100vh-140px)] bg-slate-900/80 border border-slate-800 rounded-xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 p-3 border-b border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center gap-1.5">
          {sources.map((src) => (
            <button
              key={src.id}
              type="button"
              onClick={() => onSelectSourceId(src.id)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-mono transition-colors ${
                selectedSourceId === src.id
                  ? 'bg-cyan-500/20 border border-cyan-500/50 text-cyan-300'
                  : 'bg-slate-950 border border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {src.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter logs..."
              className="bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-2.5 py-1.5 text-xs font-mono text-slate-100 w-44"
            />
          </div>

          <button
            type="button"
            onClick={() => setAutoScroll((v) => !v)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-300 inline-flex items-center gap-1.5"
          >
            {autoScroll ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {autoScroll ? 'Following' : 'Paused'}
          </button>

          <button
            type="button"
            onClick={() => void window.browcall.openLogFolder()}
            className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-300 inline-flex items-center gap-1.5"
            title="Open ~/.browcall/logs"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Folder
          </button>

          <button
            type="button"
            onClick={() => void handleClear()}
            className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-rose-700/60 text-xs font-mono text-slate-300 hover:text-rose-300 inline-flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 bg-slate-950 font-mono text-xs leading-relaxed text-slate-300 space-y-0.5">
        {filteredLines.length === 0 ? (
          <div className="text-slate-500 italic py-4">
            No log lines recorded yet for {selectedSourceId}.
          </div>
        ) : (
          filteredLines.map((line, idx) => (
            <div key={idx} className="whitespace-pre-wrap break-all hover:bg-slate-900/60 px-1 rounded">
              {line}
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
