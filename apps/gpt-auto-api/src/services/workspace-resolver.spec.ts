import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  clearWorkspaceResolverCache,
  extractWorkingDirectoryFromTexts,
  matchBridgeByCwd,
  resolveWorkspaceTarget,
  sanitizeWorkspaceId,
} from './workspace-resolver';

describe('workspace-resolver', () => {
  beforeEach(() => {
    clearWorkspaceResolverCache();
  });

  it('extracts Primary working directory from Claude Code # Environment block', () => {
    const systemPrompt = [
      "You are Claude Code, Anthropic's official CLI for Claude.",
      '# Environment',
      'You have been invoked in the following environment:',
      ' - Primary working directory: /Users/tranducy/Documents/Project/gpt-inner-call',
      ' - Is a git repository: true',
    ].join('\n');

    expect(extractWorkingDirectoryFromTexts([systemPrompt])).toBe(
      path.resolve('/Users/tranducy/Documents/Project/gpt-inner-call')
    );
  });

  it('falls back to # claudeMd Contents of path when system prompt lacks Primary working directory', () => {
    const userMessage = [
      '<system-reminder>',
      'As you answer the user\'s questions, you can use the following context:',
      '# claudeMd',
      'Contents of /Users/dev/repos/my-app/CLAUDE.md (project instructions, checked into the codebase):',
      '</system-reminder>',
      'Explain the architecture',
    ].join('\n');

    expect(extractWorkingDirectoryFromTexts(['Short system', userMessage])).toBe(
      path.resolve('/Users/dev/repos/my-app')
    );
  });

  it('matches cwd to bridge projectDir with longest-prefix precedence and ignores sibling directories', () => {
    const bridges = [
      { workspaceId: 'root_mono', projectDir: '/Users/dev/monorepo' },
      { workspaceId: 'nested_app', projectDir: '/Users/dev/monorepo/apps/web' },
    ];

    expect(matchBridgeByCwd('/Users/dev/monorepo', bridges)?.workspaceId).toBe('root_mono');
    expect(matchBridgeByCwd('/Users/dev/monorepo/packages/shared', bridges)?.workspaceId).toBe(
      'root_mono'
    );
    expect(matchBridgeByCwd('/Users/dev/monorepo/apps/web/src', bridges)?.workspaceId).toBe(
      'nested_app'
    );
    expect(matchBridgeByCwd('/Users/dev/monorepo-other', bridges)).toBeUndefined();
  });

  it('resolves workspaceId using hybrid priority: path > header > query > cwd_bridge > cwd_slug', async () => {
    const bridgeProvider = async () => [
      { workspaceId: 'custom_bridge_ws', projectDir: '/Users/dev/work/actual-folder' },
    ];

    const claudeSystem = '# Environment\n - Primary working directory: /Users/dev/work/actual-folder/sub';

    // 1. Path param wins over header, query, and cwd (and still confirms bridge projectDir from cwd)
    const fromPath = await resolveWorkspaceTarget({
      req: {
        params: { workspaceId: 'path_ws' },
        headers: { 'x-workspace-id': 'header_ws' },
        query: { workspaceId: 'query_ws' },
      },
      texts: [claudeSystem],
      bridgeProvider,
    });
    expect(fromPath).toEqual({
      workspaceId: 'path_ws',
      source: 'path',
      detectedCwd: path.resolve('/Users/dev/work/actual-folder/sub'),
      projectDir: path.resolve('/Users/dev/work/actual-folder'),
      pathConfirmed: true,
    });

    // 2. Header wins over query and cwd
    const fromHeader = await resolveWorkspaceTarget({
      req: {
        params: {},
        headers: { 'x-workspace-id': 'header_ws' },
        query: { workspaceId: 'query_ws' },
      },
      texts: [claudeSystem],
      bridgeProvider,
    });
    expect(fromHeader).toEqual({
      workspaceId: 'header_ws',
      source: 'header',
      detectedCwd: path.resolve('/Users/dev/work/actual-folder/sub'),
      projectDir: path.resolve('/Users/dev/work/actual-folder'),
      pathConfirmed: true,
    });

    // 3. Query wins over cwd
    const fromQuery = await resolveWorkspaceTarget({
      req: {
        params: {},
        headers: {},
        query: { workspaceId: 'query_ws' },
      },
      texts: [claudeSystem],
      bridgeProvider,
    });
    expect(fromQuery).toEqual({
      workspaceId: 'query_ws',
      source: 'query',
      detectedCwd: path.resolve('/Users/dev/work/actual-folder/sub'),
      projectDir: path.resolve('/Users/dev/work/actual-folder'),
      pathConfirmed: true,
    });

    // 4. Bridge match via cwd
    const fromBridge = await resolveWorkspaceTarget({
      req: { params: {}, headers: {}, query: {} },
      texts: [claudeSystem],
      bridgeProvider,
    });
    expect(fromBridge).toEqual({
      workspaceId: 'custom_bridge_ws',
      source: 'cwd_bridge',
      detectedCwd: path.resolve('/Users/dev/work/actual-folder/sub'),
      projectDir: path.resolve('/Users/dev/work/actual-folder'),
      pathConfirmed: true,
    });

    // 5. Slug fallback when cwd does not match any bridge and does not exist locally
    const fromSlug = await resolveWorkspaceTarget({
      req: { params: {}, headers: {}, query: {} },
      texts: ['# Environment\n - Primary working directory: /Users/dev/New Project!'],
      bridgeProvider,
    });
    expect(fromSlug).toEqual({
      workspaceId: 'new_project',
      source: 'cwd_slug',
      detectedCwd: path.resolve('/Users/dev/New Project!'),
      pathConfirmed: false,
    });

    // 6. Real folder on disk without bridge resolves as cwd_confirmed with projectDir
    const realDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mighty-note-backend-'));
    try {
      const confirmed = await resolveWorkspaceTarget({
        req: { params: {}, headers: {}, query: {} },
        texts: [`# Environment\n - Primary working directory: ${realDir}`],
        bridgeProvider: async () => [],
      });
      expect(confirmed.source).toBe('cwd_confirmed');
      expect(confirmed.pathConfirmed).toBe(true);
      expect(confirmed.projectDir).toBe(path.resolve(realDir));
      expect(confirmed.workspaceId).toBe(sanitizeWorkspaceId(realDir));
    } finally {
      fs.rmSync(realDir, { recursive: true, force: true });
    }

    // 6. None when no signals present
    const none = await resolveWorkspaceTarget({
      req: { params: {}, headers: {}, query: {} },
      texts: ['Just a normal chat prompt'],
      bridgeProvider,
    });
    expect(none).toEqual({ source: 'none' });
  });

  it('sanitizes workspace slugs consistently with local-mcp-bridge', () => {
    expect(sanitizeWorkspaceId('/Users/test/My-Awesome App!')).toBe('my_awesome_app');
    expect(sanitizeWorkspaceId('/Users/test/gpt-inner-call')).toBe('gpt_inner_call');
  });
});
