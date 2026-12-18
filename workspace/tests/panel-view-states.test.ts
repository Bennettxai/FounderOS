import { describe, expect, test } from 'vitest';
import type { FileReadResult, GitDiffResult } from '../src/shared/workspace-data';
import { diffView, fileView, formatBytes, FILE_VIEW_LINE_CAP, lineStats } from '../src/renderer/terminal/panel/view-states';

const diffOk = (over: Partial<Extract<GitDiffResult, { ok: true }>> = {}): GitDiffResult => ({
  ok: true,
  path: 'src/a.ts',
  oldPath: null,
  status: 'modified',
  patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-one\n+two\n',
  oldText: 'one\n',
  newText: 'two\n',
  binary: false,
  truncated: false,
  ...over,
});

const fileOk = (over: Partial<Extract<FileReadResult, { ok: true }>> = {}): FileReadResult => ({
  ok: true,
  path: 'docs/guide.md',
  text: '# Guide\n\nHello.\n',
  size: 16,
  binary: false,
  truncated: false,
  ...over,
});

describe('diffView: what a diff pane draws', () => {
  test('loading until an answer', () => {
    expect(diffView(null, null)).toEqual({ kind: 'loading' });
  });

  test('a request that threw, or a refusal from main, is an error with its sentence', () => {
    expect(diffView(null, 'channel closed')).toEqual({ kind: 'error', message: 'channel closed' });
    expect(diffView({ ok: false, error: 'There are no changes in that file for this scope.' }, null)).toEqual({
      kind: 'error',
      message: 'There are no changes in that file for this scope.',
    });
  });

  test('a binary file is not drawn', () => {
    expect(diffView(diffOk({ binary: true, patch: '', oldText: '', newText: '' }), null)).toEqual({ kind: 'binary', status: 'modified' });
  });

  test('a whole diff is drawn from both sides of the file', () => {
    expect(diffView(diffOk(), null)).toEqual({
      kind: 'diff',
      source: 'sides',
      status: 'modified',
      path: 'src/a.ts',
      oldPath: null,
      oldText: 'one\n',
      newText: 'two\n',
      patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-one\n+two\n',
      truncated: false,
    });
  });

  test('a cut diff is drawn from the patch, which is what main cut, and says it is cut', () => {
    expect(diffView(diffOk({ truncated: true }), null)).toMatchObject({ kind: 'diff', source: 'patch', truncated: true });
  });

  test('a rename keeps where the file was', () => {
    expect(diffView(diffOk({ status: 'renamed', oldPath: 'src/old.ts' }), null)).toMatchObject({ kind: 'diff', oldPath: 'src/old.ts' });
  });

  test('no difference in the text (a mode change, an empty new file) says so', () => {
    expect(diffView(diffOk({ patch: '', oldText: 'same\n', newText: 'same\n' }), null)).toEqual({ kind: 'same', status: 'modified' });
    expect(diffView(diffOk({ status: 'added', patch: '', oldText: '', newText: '' }), null)).toEqual({ kind: 'same', status: 'added' });
  });
});

describe('fileView: what a file pane draws', () => {
  test('loading, then errors with their sentence', () => {
    expect(fileView(null, null)).toEqual({ kind: 'loading' });
    expect(fileView(null, 'channel closed')).toEqual({ kind: 'error', message: 'channel closed' });
    expect(fileView({ ok: false, error: 'That file is not there.' }, null)).toEqual({ kind: 'error', message: 'That file is not there.' });
  });

  test('a binary file is not drawn; its size is said', () => {
    expect(fileView(fileOk({ binary: true, text: '', size: 2048 }), null)).toEqual({ kind: 'binary', size: 2048 });
  });

  test('a text file with its line count', () => {
    expect(fileView(fileOk(), null)).toEqual({ kind: 'text', path: 'docs/guide.md', text: '# Guide\n\nHello.\n', lines: 3, size: 16, notice: null });
  });

  test('an empty file', () => {
    expect(fileView(fileOk({ text: '', size: 0 }), null)).toEqual({ kind: 'empty' });
  });

  test('a file over the read cap shows its beginning and says how much', () => {
    const view = fileView(fileOk({ text: 'a\nb\n', size: 3 * 1024 * 1024, truncated: true }), null);
    expect(view).toMatchObject({ kind: 'text', lines: 2, notice: 'This file is 3.0 MB. Showing its first 4 B.' });
  });

  test('a file with more lines than a pane can draw shows the first ones and says so', () => {
    const text = Array.from({ length: FILE_VIEW_LINE_CAP + 50 }, (_, i) => `line ${i + 1}`).join('\n');
    const view = fileView(fileOk({ text, size: text.length }), null);
    if (view.kind !== 'text') throw new Error('expected text');
    expect(view.lines).toBe(FILE_VIEW_LINE_CAP);
    expect(view.text.split('\n')).toHaveLength(FILE_VIEW_LINE_CAP);
    expect(view.notice).toBe(`Too long to show in full: the first ${FILE_VIEW_LINE_CAP.toLocaleString('en-US')} of ${(FILE_VIEW_LINE_CAP + 50).toLocaleString('en-US')} lines.`);
  });
});

describe('small helpers', () => {
  test('formatBytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  test('lineStats counts lines the way an editor numbers them', () => {
    expect(lineStats('')).toBe(0);
    expect(lineStats('one')).toBe(1);
    expect(lineStats('one\n')).toBe(1);
    expect(lineStats('one\ntwo')).toBe(2);
    expect(lineStats('one\n\n')).toBe(2);
  });
});
