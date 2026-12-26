export interface ConversationTurn {
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp?: number;
}

export interface CompactTranscriptOptions {
  targetChars?: number;
  previousCompact?: string;
}

const DEFAULT_TARGET_CHARS = 2500;
const TRUNCATE_SUFFIX = '\n...[truncated]';
const AGENT_INIT_SYSTEM_PATTERNS: RegExp[] = [
  /you are claude code,?\s+anthropic['’]?s official cli for claude/i,
];
const SYSTEM_REMINDER_BLOCK_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;
const ANTHROPIC_BILLING_HEADER_RE = /^x-anthropic-billing-header:[^\r\n]*\r?\n?/gim;

/**
 * Strips Claude Code agent init/setup context blocks (such as `<system-reminder>`
 * skill listings, `# claudeMd` injections, tool-call reminders, and billing headers)
 * from user or transcript text while leaving actual user prompts intact.
 */
export function stripClaudeAgentInitContext(rawText: string): string {
  const text = (rawText || '').trim();
  if (!text) return '';

  const stripped = text
    .replace(SYSTEM_REMINDER_BLOCK_RE, '')
    .replace(ANTHROPIC_BILLING_HEADER_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return stripped;
}

/**
 * Strips external coding-agent CLI init prompts (e.g. Claude Code's built-in
 * system prompt) so they are not injected into browser chat windows, while
 * preserving Browcall's own `[Browcall Tool Protocol]` / `[Browcall Agent Harness]` sections.
 */
export function stripAgentInitSystemPrompt(rawSystem: string): string {
  const trimmed = stripClaudeAgentInitContext(rawSystem);
  if (!trimmed) return '';
  if (!AGENT_INIT_SYSTEM_PATTERNS.some((re) => re.test(trimmed))) {
    return trimmed;
  }

  const markerIdx = trimmed.search(/\[Browcall (?:Tool Protocol|Agent Harness)\]/i);
  if (markerIdx >= 0) {
    return trimmed.slice(markerIdx).trim();
  }
  return '';
}

/**
 * Truncates text cleanly with an ellipsis indicator when over maxChars.
 */
export function truncateText(text: string, maxChars: number): string {
  const normalized = (text || '').trim();
  if (normalized.length <= maxChars) return normalized;
  if (maxChars <= TRUNCATE_SUFFIX.length + 5) return normalized.slice(0, Math.max(0, maxChars));
  return `${normalized.slice(0, maxChars - TRUNCATE_SUFFIX.length).trimEnd()}${TRUNCATE_SUFFIX}`;
}

/**
 * Extracts text inside <session_compact>...</session_compact> if present,
 * otherwise returns the trimmed model output capped to maxChars.
 */
export function extractCompactTagOrText(rawOutput: string, maxChars = 6000): string {
  const trimmed = (rawOutput || '').trim();
  if (!trimmed) return '';

  const match = trimmed.match(/<session_compact>([\s\S]*?)<\/session_compact>/i);
  const extracted = (match ? match[1] : trimmed).trim();
  return truncateText(extracted, maxChars);
}

/**
 * Deterministically builds a compact session summary from tracked backend turns
 * and/or DOM-extracted turns when extension summary history is empty.
 */
export function buildTranscriptCompact(
  turns: ConversationTurn[],
  domTurns: ConversationTurn[] = [],
  options: CompactTranscriptOptions = {}
): string {
  const targetChars = Math.max(800, options.targetChars ?? DEFAULT_TARGET_CHARS);
  const previousCompact = (options.previousCompact || '').trim();

  const nonSystemTurns = turns
    .filter((t) => t.role !== 'system')
    .map((t) => ({ ...t, text: stripClaudeAgentInitContext(t.text) }))
    .filter((t) => t.text.length > 0);
  const sanitizedDomTurns = domTurns
    .map((t) => ({ ...t, text: stripClaudeAgentInitContext(t.text) }))
    .filter((t) => t.text.length > 0);
  const effectiveTurns =
    nonSystemTurns.length > 0 ? nonSystemTurns : sanitizedDomTurns;

  if (!previousCompact && effectiveTurns.length === 0) {
    return '';
  }

  const header = '[Previous Session Compact]';
  const parts: string[] = [header];
  let remaining = targetChars - header.length - 4;

  if (previousCompact) {
    const prevBudget = Math.min(Math.floor(targetChars * 0.45), remaining);
    const prevBlock = `Prior Compact:\n${truncateText(previousCompact, prevBudget)}`;
    parts.push(prevBlock);
    remaining -= prevBlock.length + 2;
  }

  if (effectiveTurns.length > 0 && remaining > 120) {
    const firstUser = effectiveTurns.find((t) => t.role === 'user');
    let startIdxForRecent = 0;

    if (firstUser && effectiveTurns.length > 2) {
      const objBudget = Math.min(500, Math.floor(remaining * 0.25));
      const objBlock = `Initial Goal:\n${truncateText(firstUser.text, objBudget)}`;
      parts.push(objBlock);
      remaining -= objBlock.length + 2;
      startIdxForRecent = effectiveTurns.indexOf(firstUser) + 1;
    }

    const recentSelected: string[] = [];
    for (let i = effectiveTurns.length - 1; i >= startIdxForRecent; i--) {
      const turn = effectiveTurns[i];
      const maxForTurn = Math.min(1000, Math.max(180, Math.floor(remaining * 0.55)));
      const entry = `${turn.role === 'user' ? 'User' : 'Assistant'}: ${truncateText(turn.text, maxForTurn)}`;
      if (entry.length + 2 <= remaining) {
        recentSelected.unshift(entry);
        remaining -= entry.length + 2;
      } else {
        break;
      }
    }

    if (recentSelected.length > 0) {
      parts.push(`Recent Context:\n${recentSelected.join('\n')}`);
    }
  }

  return truncateText(parts.join('\n\n'), targetChars);
}
