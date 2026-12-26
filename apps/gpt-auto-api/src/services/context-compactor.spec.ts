import {
  buildTranscriptCompact,
  extractCompactTagOrText,
  stripAgentInitSystemPrompt,
  stripClaudeAgentInitContext,
  truncateText,
} from './context-compactor';

describe('context-compactor', () => {
  it('truncates long text cleanly', () => {
    expect(truncateText('hello world', 50)).toBe('hello world');
    const out = truncateText('a'.repeat(100), 40);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(out).toContain('...[truncated]');
  });

  it('extracts content inside <session_compact> tags', () => {
    const raw = 'Sure! Here is the summary:\n<session_compact>\nGoal: Build auth.\n</session_compact>\nDone.';
    expect(extractCompactTagOrText(raw)).toBe('Goal: Build auth.');
    expect(extractCompactTagOrText('Plain compact summary')).toBe('Plain compact summary');
  });

  it('falls back to domTurns when backend turns are empty', () => {
    const summary = buildTranscriptCompact(
      [],
      [
        { role: 'user', text: 'Fix websocket bug' },
        { role: 'assistant', text: 'Checking websocket.ts' },
        { role: 'user', text: 'Add tests' },
      ],
      { targetChars: 1500 }
    );

    expect(summary).toContain('[Previous Session Compact]');
    expect(summary).toContain('Initial Goal:');
    expect(summary).toContain('Fix websocket bug');
    expect(summary).toContain('Add tests');
  });

  it('strips external Claude Code CLI init prompts while keeping Browcall Tool Protocol', () => {
    const claudeInit =
      "You are Claude Code, Anthropic's official CLI for Claude.\nLots of CLI instructions...\n\n[Browcall Tool Protocol]\nYou have access to tools.";
    expect(stripAgentInitSystemPrompt(claudeInit)).toBe(
      '[Browcall Tool Protocol]\nYou have access to tools.'
    );
    expect(
      stripAgentInitSystemPrompt("You are Claude Code, Anthropic's official CLI for Claude.\nOnly CLI text")
    ).toBe('');
    expect(stripAgentInitSystemPrompt('You are helpful.')).toBe('You are helpful.');
  });

  it('excludes Claude agent init setup context (<system-reminder> and billing headers) from user prompts and compacts', () => {
    const firstUserTurn = [
      '<system-reminder>\nThe following skills are available for use with the Skill tool:\n- keybindings-help\n</system-reminder>',
      '<system-reminder>\nAs you answer the user\'s questions, you can use the following context:\n# claudeMd\nContents of CLAUDE.md...\n</system-reminder>',
      'get project information',
    ].join('\n');

    expect(stripClaudeAgentInitContext(firstUserTurn)).toBe('get project information');
    expect(
      stripClaudeAgentInitContext('x-anthropic-billing-header: cc_version=2.1;\nHello world')
    ).toBe('Hello world');

    const compact = buildTranscriptCompact(
      [
        { role: 'user', text: firstUserTurn },
        { role: 'assistant', text: 'Here is the project summary.' },
      ],
      [],
      { targetChars: 1500 }
    );
    expect(compact).toContain('get project information');
    expect(compact).not.toContain('claudeMd');
    expect(compact).not.toContain('keybindings-help');
    expect(compact).not.toContain('<system-reminder>');
  });
});
