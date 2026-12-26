import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildFolderContext,
  clearFolderContextCache,
  confirmProjectDir,
} from './folder-context';

describe('folder-context', () => {
  beforeEach(() => {
    clearFolderContextCache();
  });

  it('confirms existing directories and rejects files or missing paths', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browcall-fc-'));
    const filePath = path.join(tmpDir, 'file.txt');
    fs.writeFileSync(filePath, 'hello', 'utf8');
    try {
      expect(confirmProjectDir(tmpDir)).toBe(path.resolve(tmpDir));
      expect(confirmProjectDir(filePath)).toBeUndefined();
      expect(confirmProjectDir(path.join(tmpDir, 'does-not-exist'))).toBeUndefined();
      expect(confirmProjectDir('')).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('generates compact context with package scripts, directory tree, and doc excerpts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'browcall-fc-'));
    fs.writeFileSync(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ name: 'mighty-note-backend', scripts: { dev: 'node dev', test: 'jest' } }),
      'utf8'
    );
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'app.ts'), 'export const ok = true;', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'CLAUDE.md'), 'Always keep endpoints RESTful.', 'utf8');

    try {
      const ctx = buildFolderContext(tmpDir);
      expect(ctx).toContain('[Package]');
      expect(ctx).toContain('Name: mighty-note-backend');
      expect(ctx).toContain('Scripts: dev, test');
      expect(ctx).toContain('[Directory Tree]');
      expect(ctx).toContain('src/');
      expect(ctx).not.toContain('node_modules/');
      expect(ctx).toContain('[CLAUDE.md]');
      expect(ctx).toContain('Always keep endpoints RESTful.');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
