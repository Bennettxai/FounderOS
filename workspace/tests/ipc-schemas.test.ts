import { describe, expect, test } from 'vitest';
import {
  ChatCancelSchema,
  ChatSendSchema,
  FilesListRequestSchema,
  FilesReadRequestSchema,
  GitChangesRequestSchema,
  GitDiffRequestSchema,
  MAX_PATH,
  MAX_PTY_WRITE,
  OpenExternalSchema,
  PtyCreateSchema,
  PtyKillSchema,
  PtyResizeSchema,
  PtyWriteSchema,
  RootRequestSchema,
  WorkspaceOpenSchema,
} from '../src/shared/ipc-schemas';

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) => schema.safeParse(v).success;

describe('pty payloads', () => {
  test('create takes a known preset, a cwd choice and sane dimensions', () => {
    expect(ok(PtyCreateSchema, { preset: 'shell', cwd: 'home', cols: 120, rows: 32 })).toBe(true);
    expect(ok(PtyCreateSchema, { preset: 'claude', cwd: 'repo', cols: 80, rows: 24 })).toBe(true);
  });

  test('attach takes only a pair of plain IDs with a workspace root and no agent launch', () => {
    const attach = { workspaceId: 'ws-1', terminalId: 'term-1' };
    const req = { preset: 'shell', cwd: { root: '/Users/b/ws' }, cols: 80, rows: 24, attach };
    expect(ok(PtyCreateSchema, req)).toBe(true);
    for (const extra of [
      { cwd: 'repo' }, { preset: 'claude' }, { attach: { workspaceId: 'ws-1' } },
      { attach: { ...attach, terminalId: '--ssh' } }, { attach: { ...attach, workspaceId: 'x/y' } },
      { attach: { ...attach, file: '/bin/sh' } }, { attach: { ...attach, host: 'cloud' } },
    ]) expect(ok(PtyCreateSchema, { ...req, ...extra })).toBe(false);
  });

  test('create refuses unknown presets, raw paths and odd sizes', () => {
    expect(ok(PtyCreateSchema, { preset: 'bash -c rm', cwd: 'home', cols: 80, rows: 24 })).toBe(false);
    expect(ok(PtyCreateSchema, { preset: 'shell', cwd: '/etc', cols: 80, rows: 24 })).toBe(false);
    expect(ok(PtyCreateSchema, { preset: 'shell', cwd: 'home', cols: 0, rows: 24 })).toBe(false);
    expect(ok(PtyCreateSchema, { preset: 'shell', cwd: 'home', cols: 80.5, rows: 24 })).toBe(false);
    expect(ok(PtyCreateSchema, { preset: 'shell', cwd: 'home', cols: 80, rows: 99999 })).toBe(false);
  });

  test('payloads are strict: no extra keys ride along', () => {
    expect(ok(PtyCreateSchema, { preset: 'shell', cwd: 'home', cols: 80, rows: 24, command: 'x' })).toBe(false);
    expect(ok(PtyKillSchema, { id: 'pty-1', force: true })).toBe(false);
  });

  test('session ids look like the ones main hands out', () => {
    expect(ok(PtyKillSchema, { id: 'pty-12' })).toBe(true);
    expect(ok(PtyKillSchema, { id: '12' })).toBe(false);
    expect(ok(PtyKillSchema, { id: 'pty-1; rm' })).toBe(false);
  });

  test('write caps the size of one chunk', () => {
    expect(ok(PtyWriteSchema, { id: 'pty-1', data: 'ls\r' })).toBe(true);
    expect(ok(PtyWriteSchema, { id: 'pty-1', data: 'x'.repeat(MAX_PTY_WRITE + 1) })).toBe(false);
    expect(ok(PtyWriteSchema, { id: 'pty-1', data: 42 })).toBe(false);
  });

  test('resize needs integer dimensions', () => {
    expect(ok(PtyResizeSchema, { id: 'pty-1', cols: 100, rows: 30 })).toBe(true);
    expect(ok(PtyResizeSchema, { id: 'pty-1', cols: -1, rows: 30 })).toBe(false);
  });
});

describe('chat payloads', () => {
  const session = '0b7c4a52-5a8e-4f63-9d3e-2f1b6c9a7d10';

  test('send takes a non-empty message and a cwd choice', () => {
    expect(ok(ChatSendSchema, { message: 'hi', cwd: 'repo', sessionId: null })).toBe(true);
    expect(ok(ChatSendSchema, { message: '   ', cwd: 'repo', sessionId: null })).toBe(false);
    expect(ok(ChatSendSchema, { message: 'hi', cwd: '/tmp', sessionId: null })).toBe(false);
  });

  test('a resumed session id must be a UUID, so it can never be read as a flag', () => {
    expect(ok(ChatSendSchema, { message: 'hi', cwd: 'repo', sessionId: session })).toBe(true);
    expect(ok(ChatSendSchema, { message: 'hi', cwd: 'repo', sessionId: '--print' })).toBe(false);
    expect(ok(ChatSendSchema, { message: 'hi', cwd: 'repo', sessionId: '-x' })).toBe(false);
  });

  test('cancel names a run', () => {
    expect(ok(ChatCancelSchema, { runId: 'run-3' })).toBe(true);
    expect(ok(ChatCancelSchema, { runId: 'pty-3' })).toBe(false);
  });
});

describe('openExternal', () => {
  test('only web and mail links', () => {
    expect(ok(OpenExternalSchema, { url: 'https://example.test' })).toBe(true);
    expect(ok(OpenExternalSchema, { url: 'file:///etc/hosts' })).toBe(false);
    expect(ok(OpenExternalSchema, { url: 'javascript:alert(1)' })).toBe(false);
  });
});

describe('a terminal in a workspace', () => {
  const base = { preset: 'shell', cols: 80, rows: 24 };

  test('cwd may also be a root main listed; the two fixed choices still work', () => {
    expect(ok(PtyCreateSchema, { ...base, cwd: { root: '/Users/b/ws/one' } })).toBe(true);
    expect(ok(PtyCreateSchema, { ...base, cwd: 'home' })).toBe(true);
    expect(ok(PtyCreateSchema, { ...base, cwd: 'repo' })).toBe(true);
  });

  test('a root is one absolute path and nothing else', () => {
    expect(ok(PtyCreateSchema, { ...base, cwd: { root: '' } })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: { root: 'relative/dir' } })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: { root: '~/x' } })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: { root: 7 } })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: { root: '/a\0b' } })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: { root: `/${'a'.repeat(MAX_PATH)}` } })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: { root: '/a', command: 'rm -rf' } })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: { path: '/a' } })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: {} })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: ['/a'] })).toBe(false);
    expect(ok(PtyCreateSchema, { ...base, cwd: null })).toBe(false);
  });

  test('the chat keeps its two choices', () => {
    expect(ok(ChatSendSchema, { message: 'hi', cwd: { root: '/a' }, sessionId: null })).toBe(false);
  });
});

describe('workspace payloads', () => {
  const root = '/Users/b/ws/one';

  test('a call that names a root takes exactly that', () => {
    expect(ok(RootRequestSchema, { root })).toBe(true);
    expect(ok(RootRequestSchema, { root, path: '/etc' })).toBe(false);
    expect(ok(RootRequestSchema, { root: 'ws/one' })).toBe(false);
    expect(ok(RootRequestSchema, {})).toBe(false);
    expect(ok(RootRequestSchema, root)).toBe(false);
  });

  test('open in Paradev takes an id, never a link or a path', () => {
    expect(ok(WorkspaceOpenSchema, { id: '5c1d2e3f-0a1b-4c2d-8e3f-000000000001' })).toBe(true);
    expect(ok(WorkspaceOpenSchema, { id: 'paradev://v2-workspace/5c1d2e3f-0a1b-4c2d-8e3f-000000000001' })).toBe(false);
    expect(ok(WorkspaceOpenSchema, { id: 'https://evil.example' })).toBe(false);
    expect(ok(WorkspaceOpenSchema, { id: '../x' })).toBe(false);
    expect(ok(WorkspaceOpenSchema, { id: 'a b' })).toBe(false);
    expect(ok(WorkspaceOpenSchema, { id: '' })).toBe(false);
    expect(ok(WorkspaceOpenSchema, { id: 'ok', url: 'paradev://x' })).toBe(false);
  });

  test('git changes: a root and one of the two scopes', () => {
    expect(ok(GitChangesRequestSchema, { root, scope: 'all' })).toBe(true);
    expect(ok(GitChangesRequestSchema, { root, scope: 'uncommitted' })).toBe(true);
    expect(ok(GitChangesRequestSchema, { root, scope: 'staged' })).toBe(false);
    expect(ok(GitChangesRequestSchema, { root, scope: 'HEAD~3' })).toBe(false);
    expect(ok(GitChangesRequestSchema, { root })).toBe(false);
    expect(ok(GitChangesRequestSchema, { root, scope: 'all', base: 'origin/evil' })).toBe(false);
  });

  test('git diff: a root, a path and a scope; no ref, no second path', () => {
    expect(ok(GitDiffRequestSchema, { root, path: 'src/a b.ts', scope: 'all' })).toBe(true);
    expect(ok(GitDiffRequestSchema, { root, path: '', scope: 'all' })).toBe(false);
    expect(ok(GitDiffRequestSchema, { root, path: 'a\0b', scope: 'all' })).toBe(false);
    expect(ok(GitDiffRequestSchema, { root, path: 'a'.repeat(MAX_PATH + 1), scope: 'all' })).toBe(false);
    expect(ok(GitDiffRequestSchema, { root, path: 7, scope: 'all' })).toBe(false);
    expect(ok(GitDiffRequestSchema, { root, path: 'a.ts', scope: 'all', oldPath: 'b.ts' })).toBe(false);
    expect(ok(GitDiffRequestSchema, { root, path: 'a.ts', scope: 'all', against: 'HEAD~1' })).toBe(false);
  });

  test('files: a directory may be the root itself; a file needs a name', () => {
    expect(ok(FilesListRequestSchema, { root, dir: '' })).toBe(true);
    expect(ok(FilesListRequestSchema, { root, dir: 'src/deep' })).toBe(true);
    expect(ok(FilesListRequestSchema, { root })).toBe(false);
    expect(ok(FilesListRequestSchema, { root, dir: 'a\0' })).toBe(false);
    expect(ok(FilesListRequestSchema, { root, dir: '', recursive: true })).toBe(false);
    expect(ok(FilesReadRequestSchema, { root, path: 'README.md' })).toBe(true);
    expect(ok(FilesReadRequestSchema, { root, path: '' })).toBe(false);
    expect(ok(FilesReadRequestSchema, { root, path: 'README.md', encoding: 'base64' })).toBe(false);
  });

  // The schemas only check the shape. Whether the root is one main listed, and
  // whether the path stays inside it, is decided in main against the real
  // filesystem (tests/roots.test.ts, tests/workspace-data.test.ts).
  test('a path with .. passes the shape check; main refuses it', () => {
    expect(ok(FilesReadRequestSchema, { root, path: '../x' })).toBe(true);
  });
});
