import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { KnownRoots, resolveInside, resolveRoot } from '../src/main/workspaces/roots';

/**
 * A real folder tree with real symlinks, in the OS temp dir:
 *
 *   T/root/            the listed workspace
 *     a.txt  ..notes  sub/b.txt  sub/deep/c.txt
 *     link-in -> sub            link-file-in -> a.txt
 *     link-out -> ../outside    link-file-out -> ../outside/secret.txt
 *     sub/link-up -> ..         sub/link-far -> ../..
 *     broken -> nowhere         loop -> loop
 *   T/outside/secret.txt
 *   T/root-sibling/x.txt        shares the root's name as a prefix
 *   T/unlisted/                 a real folder main never handed out
 *   T/alias -> root             a link to the listed root, itself unlisted
 *   T/linked-root -> root       listed as a root
 */
let T: string;
let ROOT: string;
let REAL_ROOT: string;
const roots = new KnownRoots();

beforeAll(() => {
  T = mkdtempSync(path.join(os.tmpdir(), 'founderos-roots-'));
  ROOT = path.join(T, 'root');
  for (const dir of ['root/sub/deep', 'outside', 'root-sibling', 'unlisted']) mkdirSync(path.join(T, dir), { recursive: true });
  const write = (rel: string, text = 'x\n') => writeFileSync(path.join(T, rel), text);
  write('root/a.txt', 'alpha\n');
  write('root/..notes');
  write('root/sub/b.txt');
  write('root/sub/deep/c.txt');
  write('outside/secret.txt', 'secret\n');
  write('root-sibling/x.txt');
  const link = (target: string, at: string) => symlinkSync(target, path.join(T, at));
  link('sub', 'root/link-in');
  link('a.txt', 'root/link-file-in');
  link('../outside', 'root/link-out');
  link('../outside/secret.txt', 'root/link-file-out');
  link('..', 'root/sub/link-up');
  link('../..', 'root/sub/link-far');
  link('nowhere', 'root/broken');
  link('loop', 'root/loop');
  link('root', 'alias');
  link('root', 'linked-root');
  REAL_ROOT = realpathSync(ROOT);
  roots.add(ROOT);
  roots.add(path.join(T, 'linked-root'));
  roots.add(path.join(T, 'was-here-once'));
});

afterAll(() => rmSync(T, { recursive: true, force: true }));

describe('KnownRoots: the folders main has handed out', () => {
  test('knows exactly the paths it was given', () => {
    expect(roots.has(ROOT)).toBe(true);
    expect(roots.has(path.join(T, 'unlisted'))).toBe(false);
    expect(roots.list()).toContain(ROOT);
  });

  test('a path is stored normalized, so the one handed out is the one that matches', () => {
    const r = new KnownRoots();
    r.add('/w/one/');
    r.add('/w/a/../two');
    expect(r.list()).toEqual(['/w/one', '/w/two']);
    expect(r.has('/w/one')).toBe(true);
    expect(r.has('/w/one/')).toBe(false);
  });

  test('refuses to register anything that is not absolute', () => {
    const r = new KnownRoots();
    r.add('relative/dir');
    r.add('');
    expect(r.list()).toEqual([]);
  });
});

describe('resolveRoot: every call names a root, and it must be a listed one', () => {
  test('a listed folder resolves to where it really is', async () => {
    expect(await resolveRoot(roots, ROOT)).toEqual({ ok: true, root: ROOT, realRoot: REAL_ROOT });
  });

  test('a root that was never listed is refused, however it is spelled', async () => {
    const never = [
      path.join(T, 'unlisted'),
      T,
      path.join(ROOT, 'sub'),
      `${ROOT}/`,
      `${ROOT}/.`,
      `${ROOT}/../root`,
      `${ROOT}/sub/..`,
      path.join(T, 'alias'),
      path.join(T, 'root-sibling'),
      REAL_ROOT === ROOT ? `${ROOT}-x` : REAL_ROOT,
      '/',
      '/etc',
      os.homedir(),
      'root',
      '.',
      '',
      '~',
    ];
    for (const root of never) {
      const r = await resolveRoot(roots, root);
      expect(r, root).toMatchObject({ ok: false });
      if (!r.ok) expect(r.error).toMatch(/not one of the listed/);
    }
  });

  test('anything that is not a string is refused', async () => {
    for (const root of [null, undefined, 7, {}, [ROOT], { root: ROOT }]) {
      expect(await resolveRoot(roots, root)).toMatchObject({ ok: false });
    }
  });

  test('a listed folder that is gone says so', async () => {
    const r = await resolveRoot(roots, path.join(T, 'was-here-once'));
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/not there/);
  });

  test('a listed file is not a folder', async () => {
    const r = new KnownRoots();
    r.add(path.join(ROOT, 'a.txt'));
    expect(await resolveRoot(r, path.join(ROOT, 'a.txt'))).toMatchObject({ ok: false });
  });

  test('a listed root that is a link works from where it really is', async () => {
    const linked = path.join(T, 'linked-root');
    expect(await resolveRoot(roots, linked)).toEqual({ ok: true, root: linked, realRoot: REAL_ROOT });
  });
});

describe('resolveInside: a path must really be inside its root', () => {
  const inside = (rel: unknown, mode: 'follow' | 'leaf' = 'follow') => resolveInside(REAL_ROOT, rel, mode);

  test('the root itself, files and folders inside it', async () => {
    expect(await inside('')).toEqual({ ok: true, rel: '', abs: REAL_ROOT, exists: true });
    expect(await inside('.')).toEqual({ ok: true, rel: '', abs: REAL_ROOT, exists: true });
    expect(await inside('a.txt')).toEqual({ ok: true, rel: 'a.txt', abs: path.join(REAL_ROOT, 'a.txt'), exists: true });
    expect(await inside('sub/deep/c.txt')).toMatchObject({ ok: true, rel: 'sub/deep/c.txt', exists: true });
  });

  test('a sloppy but honest path is tidied', async () => {
    expect(await inside('./sub//b.txt')).toMatchObject({ ok: true, rel: 'sub/b.txt' });
    expect(await inside('sub/')).toMatchObject({ ok: true, rel: 'sub' });
  });

  test('a name that only starts with two dots is a name', async () => {
    expect(await inside('..notes')).toMatchObject({ ok: true, rel: '..notes', exists: true });
  });

  test('.. is refused, even when it would land back inside', async () => {
    for (const rel of ['..', '../', '../outside/secret.txt', 'sub/../../outside/secret.txt', 'sub/..', 'sub/../a.txt', 'sub/deep/../../..', './..', 'a.txt/..']) {
      const r = await inside(rel);
      expect(r, rel).toMatchObject({ ok: false });
      if (!r.ok) expect(r.error).toMatch(/outside|relative/);
    }
  });

  test('an absolute path is refused, even one that points inside the root', async () => {
    for (const rel of ['/etc/passwd', '/', path.join(REAL_ROOT, 'a.txt'), REAL_ROOT, path.join(T, 'outside', 'secret.txt')]) {
      expect(await inside(rel), rel).toMatchObject({ ok: false });
    }
  });

  test('a sibling folder that shares the root as a prefix is outside', async () => {
    expect(await resolveInside(REAL_ROOT, '../root-sibling/x.txt', 'follow')).toMatchObject({ ok: false });
    // and when asked from a root whose name is a prefix of another folder's
    const sibling = await resolveInside(path.join(realpathSync(T), 'root'), 'a.txt', 'follow');
    expect(sibling).toMatchObject({ ok: true });
  });

  test('a link that stays inside is followed', async () => {
    expect(await inside('link-in/b.txt')).toEqual({ ok: true, rel: 'link-in/b.txt', abs: path.join(REAL_ROOT, 'sub', 'b.txt'), exists: true });
    expect(await inside('link-file-in')).toEqual({ ok: true, rel: 'link-file-in', abs: path.join(REAL_ROOT, 'a.txt'), exists: true });
    expect(await inside('sub/link-up/a.txt')).toMatchObject({ ok: true, abs: path.join(REAL_ROOT, 'a.txt') });
  });

  test('a link that leaves the root is never followed: folder, file, or through a second link', async () => {
    for (const rel of [
      'link-out',
      'link-out/secret.txt',
      'link-file-out',
      'sub/link-far',
      'sub/link-far/outside/secret.txt',
      'link-in/link-far/outside/secret.txt',
      'sub/link-up/link-out/secret.txt',
      'link-out/not-there.txt',
    ]) {
      const r = await inside(rel);
      expect(r, rel).toMatchObject({ ok: false });
      if (!r.ok) expect(r.error).toMatch(/outside/);
    }
  });

  test('a link that leads nowhere, or to itself, is refused', async () => {
    expect(await inside('broken')).toMatchObject({ ok: false });
    expect(await inside('broken/x')).toMatchObject({ ok: false });
    expect(await inside('loop')).toMatchObject({ ok: false });
    expect(await inside('loop/x')).toMatchObject({ ok: false });
  });

  test('a path that is not there is allowed when everything above it is inside (a deleted file)', async () => {
    expect(await inside('gone.txt')).toEqual({ ok: true, rel: 'gone.txt', abs: path.join(REAL_ROOT, 'gone.txt'), exists: false });
    expect(await inside('sub/removed/dir/file.txt')).toMatchObject({ ok: true, exists: false });
    expect(await inside('link-in/gone.txt')).toMatchObject({ ok: true, exists: false });
    expect(await inside('a.txt/below-a-file')).toMatchObject({ ok: true, exists: false });
  });

  test('NUL bytes, other types and absurd lengths are refused', async () => {
    expect(await inside('a.txt\0.png')).toMatchObject({ ok: false });
    expect(await inside('sub/\0')).toMatchObject({ ok: false });
    for (const rel of [null, undefined, 3, {}, ['a.txt']]) expect(await inside(rel)).toMatchObject({ ok: false });
    expect(await inside('a/'.repeat(5000))).toMatchObject({ ok: false });
  });

  describe('leaf mode: the last name is looked at, not followed (git diffs a link as a link)', () => {
    test('a link is returned as itself when its folder is inside', async () => {
      expect(await inside('link-file-out', 'leaf')).toEqual({
        ok: true,
        rel: 'link-file-out',
        abs: path.join(REAL_ROOT, 'link-file-out'),
        exists: true,
      });
      expect(await inside('broken', 'leaf')).toMatchObject({ ok: true, abs: path.join(REAL_ROOT, 'broken'), exists: true });
      expect(await inside('gone.txt', 'leaf')).toMatchObject({ ok: true, exists: false });
    });

    test('but the folders above it are still followed and must be inside', async () => {
      expect(await inside('link-out/secret.txt', 'leaf')).toMatchObject({ ok: false });
      expect(await inside('sub/link-far/outside/secret.txt', 'leaf')).toMatchObject({ ok: false });
      expect(await inside('../outside/secret.txt', 'leaf')).toMatchObject({ ok: false });
      expect(await inside('/etc/passwd', 'leaf')).toMatchObject({ ok: false });
      expect(await inside('link-in/b.txt', 'leaf')).toMatchObject({ ok: true, abs: path.join(REAL_ROOT, 'sub', 'b.txt') });
    });

    test('the root itself has no leaf to hold back', async () => {
      expect(await inside('', 'leaf')).toEqual({ ok: true, rel: '', abs: REAL_ROOT, exists: true });
    });
  });
});
