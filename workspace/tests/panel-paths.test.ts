import { describe, expect, test } from 'vitest';
import { baseName, groupFilesByFolder, renameSourceLabel, splitPath } from '../src/renderer/terminal/panel/paths';

describe('splitPath: a row shows the folder dimmed, then the file name', () => {
  test('the folder keeps its trailing slash', () => {
    expect(splitPath('src/app/page.tsx')).toEqual({ dir: 'src/app/', name: 'page.tsx' });
  });

  test('a file at the top level has no folder', () => {
    expect(splitPath('notes.md')).toEqual({ dir: '', name: 'notes.md' });
  });

  test('baseName is the last segment', () => {
    expect(baseName('a/b/c.txt')).toBe('c.txt');
    expect(baseName('c.txt')).toBe('c.txt');
  });
});

describe('renameSourceLabel: what a renamed row shows before the arrow', () => {
  test('the old name when the name changed', () => {
    expect(renameSourceLabel('src/new-name.ts', 'src/old-name.ts')).toBe('old-name.ts');
  });

  test('the old folder when only the folder changed', () => {
    expect(renameSourceLabel('lib/util.ts', 'src/util.ts')).toBe('src/');
  });

  test('the top level reads ./', () => {
    expect(renameSourceLabel('lib/util.ts', 'util.ts')).toBe('./');
  });
});

describe('groupFilesByFolder: the folders layout of the Changes tab', () => {
  const file = (path: string) => ({ path });

  test('one group per parent folder, top level first, then folders by path; files by name', () => {
    const groups = groupFilesByFolder([file('src/b.ts'), file('zeta.md'), file('docs/guide.md'), file('src/a.ts'), file('alpha.md'), file('src/deep/x.ts')]);
    expect(groups.map((g) => [g.folder, g.files.map((f) => f.path)])).toEqual([
      ['', ['alpha.md', 'zeta.md']],
      ['docs/', ['docs/guide.md']],
      ['src/', ['src/a.ts', 'src/b.ts']],
      ['src/deep/', ['src/deep/x.ts']],
    ]);
  });

  test('no files, no groups', () => {
    expect(groupFilesByFolder([])).toEqual([]);
  });
});
