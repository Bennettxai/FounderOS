import { describe, expect, test } from 'vitest';
import type { FileEntry, FilesListResult } from '../src/shared/workspace-data';
import { applyListing, createTreeBook, dirOfTreePath, dirsToFetch, entryAt, ignoredPaths, linkNote, treePath } from '../src/renderer/terminal/panel/tree-book';

const entry = (path: string, kind: FileEntry['kind'] = 'file', over: Partial<FileEntry> = {}): FileEntry => ({
  name: path.split('/').pop()!,
  path,
  kind,
  ignored: false,
  ...over,
});

const listing = (dir: string, entries: FileEntry[], over: Partial<Extract<FilesListResult, { ok: true }>> = {}): Extract<FilesListResult, { ok: true }> => ({
  ok: true,
  dir,
  entries,
  truncated: false,
  ignoreChecked: true,
  ...over,
});

describe('treePath: how an entry is named in the tree', () => {
  test('a folder ends with a slash, a file does not', () => {
    expect(treePath(entry('src', 'dir'))).toBe('src/');
    expect(treePath(entry('src/a.ts'))).toBe('src/a.ts');
  });

  test('a link to a folder inside the workspace opens like a folder; any other link is a row', () => {
    expect(treePath(entry('lib', 'symlink', { linkTo: 'dir' }))).toBe('lib/');
    expect(treePath(entry('readme', 'symlink', { linkTo: 'file' }))).toBe('readme');
    expect(treePath(entry('away', 'symlink', { linkTo: 'outside' }))).toBe('away');
    expect(treePath(entry('dead', 'symlink', { linkTo: 'missing' }))).toBe('dead');
  });

  test('dirOfTreePath is the way back', () => {
    expect(dirOfTreePath('src/')).toBe('src');
    expect(dirOfTreePath('src/deep/')).toBe('src/deep');
  });
});

describe('applyListing: one files.list answer into the tree', () => {
  test('the root listing adds its entries; folders wait to be opened', () => {
    const book = createTreeBook();
    const ops = applyListing(book, listing('', [entry('src', 'dir'), entry('docs', 'dir'), entry('a.md')]));
    expect(ops).toEqual({ add: ['src/', 'docs/', 'a.md'], remove: [] });
    expect(book.loaded.has('')).toBe(true);
    expect([...book.candidates]).toEqual(['src', 'docs']);
  });

  test('opening a folder adds its children and takes it off the waiting list', () => {
    const book = createTreeBook();
    applyListing(book, listing('', [entry('src', 'dir')]));
    const ops = applyListing(book, listing('src', [entry('src/deep', 'dir'), entry('src/a.ts')]));
    expect(ops.add).toEqual(['src/deep/', 'src/a.ts']);
    expect(book.loaded.has('src')).toBe(true);
    expect([...book.candidates]).toEqual(['src/deep']);
  });

  test('listing a folder again removes what is gone, with everything under it, and adds what is new', () => {
    const book = createTreeBook();
    applyListing(book, listing('', [entry('src', 'dir'), entry('old.md')]));
    applyListing(book, listing('src', [entry('src/a.ts')]));
    const ops = applyListing(book, listing('', [entry('new.md')]));
    expect(ops.add).toEqual(['new.md']);
    expect(ops.remove.sort()).toEqual(['old.md', 'src/']);
    expect(book.known.has('src/a.ts')).toBe(false);
    expect(book.loaded.has('src')).toBe(false);
    expect(entryAt(book, 'src/a.ts')).toBeNull();
  });

  test('an entry that turned from a file into a folder is replaced', () => {
    const book = createTreeBook();
    applyListing(book, listing('', [entry('thing')]));
    const ops = applyListing(book, listing('', [entry('thing', 'dir')]));
    expect(ops).toEqual({ add: ['thing/'], remove: ['thing'] });
  });

  test('a folder cut at the cap is remembered as cut', () => {
    const book = createTreeBook();
    applyListing(book, listing('', [entry('a.md')], { truncated: true }));
    expect(book.truncated.has('')).toBe(true);
    applyListing(book, listing('', [entry('a.md')]));
    expect(book.truncated.has('')).toBe(false);
  });
});

describe('dirsToFetch: an opened folder is listed once', () => {
  test('only folders that are open, not loaded and not being asked for', () => {
    const book = createTreeBook();
    applyListing(book, listing('', [entry('src', 'dir'), entry('docs', 'dir'), entry('tests', 'dir')]));
    const open = new Set(['src/', 'docs/']);
    book.inflight.add('docs');
    expect(dirsToFetch(book, (p) => open.has(p))).toEqual(['src']);

    applyListing(book, listing('src', []));
    expect(dirsToFetch(book, (p) => open.has(p))).toEqual([]);
  });
});

describe('what the tree marks', () => {
  test('ignoredPaths: the entries git ignores, as tree paths', () => {
    const book = createTreeBook();
    applyListing(book, listing('', [entry('node_modules', 'dir', { ignored: true }), entry('.env', 'file', { ignored: true }), entry('a.md')]));
    expect(ignoredPaths(book)).toEqual(['node_modules/', '.env']);
  });

  test('entryAt finds the entry behind a row', () => {
    const book = createTreeBook();
    applyListing(book, listing('', [entry('src', 'dir'), entry('a.md', 'file', { size: 12 })]));
    expect(entryAt(book, 'a.md')).toMatchObject({ path: 'a.md', size: 12 });
    expect(entryAt(book, 'src/')).toMatchObject({ kind: 'dir' });
    expect(entryAt(book, 'nope')).toBeNull();
  });

  test('linkNote: what a link row says', () => {
    expect(linkNote(entry('a.md'))).toBeNull();
    expect(linkNote(entry('lib', 'symlink', { linkTo: 'dir' }))).toBe('Link to a folder');
    expect(linkNote(entry('readme', 'symlink', { linkTo: 'file' }))).toBe('Link to a file');
    expect(linkNote(entry('away', 'symlink', { linkTo: 'outside' }))).toBe('Link that leads outside this workspace');
    expect(linkNote(entry('dead', 'symlink', { linkTo: 'missing' }))).toBe('Link to something that is not there');
    expect(linkNote(entry('odd', 'symlink'))).toBe('Link');
  });
});
