import React, { useMemo, useState } from 'react';
import { BookOpen, Check, Copy, Terminal } from 'lucide-react';
import { DesktopSnapshot } from 'interfaces';

type DocTab = 'manual' | 'claude' | 'codex' | 'gemini' | 'clients';

interface ConnectionSetupDocsProps {
  snapshot: DesktopSnapshot;
}

interface CodeBlockProps {
  id: string;
  title: string;
  subtitle?: string;
  code: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
}

const CodeBlock: React.FC<CodeBlockProps> = ({
  id,
  title,
  subtitle,
  code,
  copiedKey,
  onCopy,
}) => (
  <div className="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden">
    <div className="flex items-center justify-between gap-2 px-3.5 py-2 bg-slate-900/90 border-b border-slate-800">
      <div className="min-w-0">
        <div className="text-xs font-mono font-semibold text-slate-200">{title}</div>
        {subtitle && <div className="text-[11px] text-slate-400 truncate">{subtitle}</div>}
      </div>
      <button
        type="button"
        onClick={() => onCopy(id, code)}
        className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-cyan-300 inline-flex items-center gap-1.5 shrink-0"
      >
        {copiedKey === id ? (
          <>
            <Check className="w-3.5 h-3.5 text-emerald-400" />
            Copied
          </>
        ) : (
          <>
            <Copy className="w-3.5 h-3.5" />
            Copy
          </>
        )}
      </button>
    </div>
    <pre className="p-3.5 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed whitespace-pre">
      {code}
    </pre>
  </div>
);

export const ConnectionSetupDocs: React.FC<ConnectionSetupDocsProps> = ({ snapshot }) => {
  const { config, ngrokUrl } = snapshot;
  const [activeDocTab, setActiveDocTab] = useState<DocTab>('manual');
  const [selectedWorkspace, setSelectedWorkspace] = useState<string>(
    config.bridges[0]?.workspaceId || 'my_project'
  );
  const [usePublicNgrok, setUsePublicNgrok] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const apiBase = `http://localhost:${config.api.httpPort}`;
  const gwBase =
    usePublicNgrok && ngrokUrl ? ngrokUrl : `http://localhost:${config.gateway.httpPort}`;
  const wsParam = selectedWorkspace ? `?workspaceId=${selectedWorkspace}` : '';

  const handleCopy = async (key: string, text: string) => {
    await window.browcall.copyText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const docTabs: Array<{ key: DocTab; label: string }> = [
    { key: 'manual', label: 'Manual API (cURL)' },
    { key: 'claude', label: 'Claude Code (zsh)' },
    { key: 'codex', label: 'Codex (zsh)' },
    { key: 'gemini', label: 'Gemini (zsh)' },
    { key: 'clients', label: 'Cursor / Desktop MCP' },
  ];

  const workspaceOptions = useMemo(() => {
    const ids = config.bridges.map((b) => b.workspaceId).filter(Boolean);
    return Array.from(new Set(ids));
  }, [config.bridges]);

  const curlOpenAiStream = `curl -N ${apiBase}/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-auto",
    "outputFormat": "markdown",
    "stream": true,
    "messages": [
      { "role": "user", "content": "Summarize the project architecture" }
    ]
  }'`;

  const curlAnthropic = `curl -N ${apiBase}/v1/messages \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-3-5-sonnet",
    "stream": true,
    "system": "You are a concise coding assistant.",
    "messages": [
      { "role": "user", "content": "Review this function for edge cases" }
    ]
  }'`;

  const curlSse = `curl -N "${apiBase}/sse?prompt=Explain+event+loops&outputFormat=markdown"`;

  const curlMcpGateway = `# List aggregated tools for workspace "${selectedWorkspace}"
curl -X POST "${gwBase}/mcp${wsParam}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list",
    "params": {}
  }'`;

  const claudeZsh = `# ~/.zshrc — Browcall + Claude Code CLI
export ANTHROPIC_BASE_URL="${apiBase}"
export ANTHROPIC_API_KEY="browcall-local"

# Optional helper alias so your normal Claude account stays untouched
alias browcall-claude='ANTHROPIC_BASE_URL="${apiBase}" ANTHROPIC_API_KEY="browcall-local" claude'

# Reload shell: source ~/.zshrc`;

  const claudeMcpCmd = `# Register Browcall MCP Gateway in Claude Code CLI
claude mcp add --transport http browcall-${selectedWorkspace} "${gwBase}/mcp${wsParam}"`;

  const codexZsh = `# ~/.zshrc — Browcall + OpenAI Codex CLI
export OPENAI_BASE_URL="${apiBase}/v1"
export OPENAI_API_KEY="browcall-local"

# Optional scoped helper
alias browcall-codex='OPENAI_BASE_URL="${apiBase}/v1" OPENAI_API_KEY="browcall-local" codex'

# Reload shell: source ~/.zshrc`;

  const codexToml = `# ~/.codex/config.toml
model = "gpt-auto"
model_provider = "browcall"

[model_providers.browcall]
name = "Browcall Local"
base_url = "${apiBase}/v1"
env_key = "OPENAI_API_KEY"

[mcp_servers.browcall_${selectedWorkspace}]
url = "${gwBase}/mcp${wsParam}"`;

  const geminiZsh = `# ~/.zshrc — Browcall + Gemini CLI / OpenAI-compatible tools
export BROWCALL_API_URL="${apiBase}"
export BROWCALL_MCP_URL="${gwBase}/mcp${wsParam}"

# Add MCP Gateway to Gemini CLI (~/.gemini/settings.json) or launch with Browcall env
alias browcall-env='export OPENAI_BASE_URL="${apiBase}/v1" ANTHROPIC_BASE_URL="${apiBase}" OPENAI_API_KEY="browcall-local"'`;

  const geminiSettingsJson = `{
  "mcpServers": {
    "browcall_${selectedWorkspace}": {
      "httpUrl": "${gwBase}/mcp${wsParam}",
      "headers": {
        "x-workspace-id": "${selectedWorkspace}"
      }
    }
  }
}`;

  const cursorMcpJson = `{
  "mcpServers": {
    "browcall-${selectedWorkspace}": {
      "url": "${gwBase}/mcp${wsParam}",
      "headers": {
        "x-workspace-id": "${selectedWorkspace}"
      }
    }
  }
}`;

  const claudeDesktopJson = `{
  "mcpServers": {
    "browcall-${selectedWorkspace}": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-remote",
        "${gwBase}/sse${wsParam}"
      ]
    }
  }
}`;

  const openaiSdkZsh = `# ~/.zshrc — Cursor / LangChain / OpenAI SDK clients
export OPENAI_BASE_URL="${apiBase}/v1"
export OPENAI_API_KEY="browcall-local"`;

  return (
    <div className="space-y-5">
      {/* Header & Dynamic Target Controls */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BookOpen className="w-4 h-4 text-cyan-400" />
          <div>
            <div className="text-sm font-semibold text-slate-100">
              Connection &amp; Client Setup Documentation
            </div>
            <div className="text-xs text-slate-400">
              Snippets auto-fill from your configured ports (<code className="font-mono text-cyan-300">:{config.api.httpPort}</code> /{' '}
              <code className="font-mono text-indigo-300">:{config.gateway.httpPort}</code>) and workspace bridges.
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label className="text-[11px] font-mono uppercase text-slate-400">Workspace:</label>
            {workspaceOptions.length > 0 ? (
              <select
                value={selectedWorkspace}
                onChange={(e) => setSelectedWorkspace(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-cyan-300"
              >
                {workspaceOptions.map((ws) => (
                  <option key={ws} value={ws}>
                    {ws}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={selectedWorkspace}
                onChange={(e) => setSelectedWorkspace(e.target.value)}
                placeholder="my_project"
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs font-mono text-cyan-300 w-32"
              />
            )}
          </div>

          {ngrokUrl && (
            <label className="inline-flex items-center gap-2 text-xs font-mono text-emerald-300 cursor-pointer">
              <input
                type="checkbox"
                checked={usePublicNgrok}
                onChange={(e) => setUsePublicNgrok(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-emerald-500"
              />
              Use ngrok URL
            </label>
          )}
        </div>
      </div>

      {/* Sub-tabs per Client / Method */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-800 pb-3">
        {docTabs.map((tab) => {
          const active = activeDocTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveDocTab(tab.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors ${
                active
                  ? 'bg-cyan-500/20 border border-cyan-500/50 text-cyan-300 font-semibold'
                  : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeDocTab === 'manual' && (
        <div className="space-y-4">
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                API Endpoints &amp; Request Parameters
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="text-[10px] uppercase text-slate-500 border-b border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Endpoint</th>
                    <th className="py-2 px-3">Method</th>
                    <th className="py-2 px-3">Parameters</th>
                    <th className="py-2 pl-3">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-300">
                  <tr>
                    <td className="py-2.5 pr-3 text-cyan-300">/v1/chat/completions</td>
                    <td className="py-2.5 px-3">POST</td>
                    <td className="py-2.5 px-3">
                      <span className="text-slate-100">messages</span> (req),{' '}
                      <span className="text-slate-100">stream</span> (bool),{' '}
                      <span className="text-slate-100">outputFormat</span> (markdown|plain|json),{' '}
                      <span className="text-slate-100">model</span>
                    </td>
                    <td className="py-2.5 pl-3 text-slate-400">OpenAI-compatible; last 50k chars</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 text-cyan-300">/v1/messages</td>
                    <td className="py-2.5 px-3">POST</td>
                    <td className="py-2.5 px-3">
                      <span className="text-slate-100">messages</span> (req),{' '}
                      <span className="text-slate-100">system</span>,{' '}
                      <span className="text-slate-100">model</span>,{' '}
                      <span className="text-slate-100">stream</span> (default true)
                    </td>
                    <td className="py-2.5 pl-3 text-slate-400">Anthropic Messages API; caches initialContext</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 text-cyan-300">/sse, /v1/sse, /v1/chat/sse</td>
                    <td className="py-2.5 px-3">GET / POST</td>
                    <td className="py-2.5 px-3">
                      <span className="text-slate-100">prompt</span> / <span className="text-slate-100">q</span> /{' '}
                      <span className="text-slate-100">messages</span>,{' '}
                      <span className="text-slate-100">outputFormat</span>,{' '}
                      <span className="text-slate-100">agentFormat</span>
                    </td>
                    <td className="py-2.5 pl-3 text-slate-400">Raw SSE (`connected`, `delta`, `stop`)</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 text-indigo-300">/mcp &amp; /sse (Gateway)</td>
                    <td className="py-2.5 px-3">POST / GET</td>
                    <td className="py-2.5 px-3">
                      <span className="text-slate-100">?workspaceId=</span> or{' '}
                      <span className="text-slate-100">x-workspace-id</span>,{' '}
                      <span className="text-slate-100">?bridgeId=</span>
                    </td>
                    <td className="py-2.5 pl-3 text-slate-400">Strict workspace-scoped JSON-RPC 2.0</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <CodeBlock
            id="curl-openai"
            title="OpenAI Chat Completions (cURL Streaming)"
            subtitle={`POST ${apiBase}/v1/chat/completions`}
            code={curlOpenAiStream}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
          <CodeBlock
            id="curl-anthropic"
            title="Anthropic Messages API (cURL)"
            subtitle={`POST ${apiBase}/v1/messages`}
            code={curlAnthropic}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
          <CodeBlock
            id="curl-sse"
            title="Live Rendering SSE Stream (cURL)"
            subtitle={`GET ${apiBase}/sse`}
            code={curlSse}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
          <CodeBlock
            id="curl-mcp"
            title="MCP Gateway Direct JSON-RPC Call (cURL)"
            subtitle={`POST ${gwBase}/mcp${wsParam}`}
            code={curlMcpGateway}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
        </div>
      )}

      {activeDocTab === 'claude' && (
        <div className="space-y-4">
          <CodeBlock
            id="claude-zsh"
            title="Claude Code CLI — ~/.zshrc Configuration"
            subtitle="Routes Claude Code completions through gpt-auto-api (/v1/messages)"
            code={claudeZsh}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
          <CodeBlock
            id="claude-mcp"
            title="Register Browcall MCP Gateway in Claude Code CLI"
            subtitle={`Exposes tools for workspace "${selectedWorkspace}"`}
            code={claudeMcpCmd}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
        </div>
      )}

      {activeDocTab === 'codex' && (
        <div className="space-y-4">
          <CodeBlock
            id="codex-zsh"
            title="OpenAI Codex CLI — ~/.zshrc Configuration"
            subtitle="Sets OpenAI-compatible base URL to gpt-auto-api (/v1)"
            code={codexZsh}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
          <CodeBlock
            id="codex-toml"
            title="Codex Provider & MCP Config — ~/.codex/config.toml"
            subtitle={`Configures Browcall provider and workspace "${selectedWorkspace}" MCP server`}
            code={codexToml}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
        </div>
      )}

      {activeDocTab === 'gemini' && (
        <div className="space-y-4">
          <CodeBlock
            id="gemini-zsh"
            title="Gemini CLI / Multi-Agent — ~/.zshrc Configuration"
            subtitle="Shell environment variables and quick switcher alias"
            code={geminiZsh}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
          <CodeBlock
            id="gemini-json"
            title="Gemini CLI MCP Settings — ~/.gemini/settings.json"
            subtitle={`Connects Gemini CLI to mcp-gateway (${gwBase}/mcp${wsParam})`}
            code={geminiSettingsJson}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
        </div>
      )}

      {activeDocTab === 'clients' && (
        <div className="space-y-4">
          <CodeBlock
            id="openai-sdk-zsh"
            title="OpenAI SDK / LangChain / Cursor — ~/.zshrc"
            subtitle="Standard OpenAI environment variables"
            code={openaiSdkZsh}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
          <CodeBlock
            id="cursor-mcp"
            title="Cursor / Streamable HTTP Client — .cursor/mcp.json"
            subtitle={`Workspace-scoped HTTP MCP endpoint (${gwBase}/mcp${wsParam})`}
            code={cursorMcpJson}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
          <CodeBlock
            id="claude-desktop"
            title="Claude Desktop (SSE Remote Bridge) — claude_desktop_config.json"
            subtitle={`Uses @modelcontextprotocol/server-remote against ${gwBase}/sse${wsParam}`}
            code={claudeDesktopJson}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
        </div>
      )}
    </div>
  );
};
