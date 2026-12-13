import {
  buildTranscriptCompact,
  extractCompactTagOrText,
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
});
