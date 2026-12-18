import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createExec } from '../src/main/exec';
import { listDirectory } from '../src/main/files/list';
import { FILE_READ_CAP, readFileText } from '../src/main/files/read';
import { countLines, decodeCapped, looksBinary } from '../src/main/files/text';
import { createGit } from '../src/main/git/run';
import { FileReadResultSchema, FilesListResultSchema } from '../src/shared/workspace-data';

/**
 * A real tree in the OS temp dir:
 *
 *   T/root/  README.md  b-file.txt  B-file2.txt  .hidden  empty.txt  utf8.txt
 *            big.txt (600 KB)  image.bin  A-dir/inner.txt  z-dir/  .git/HEAD
 *            link-in -> README.md   link-dir -> A-dir
 *            link-out -> ../outside.txt   link-dir-out -> ../outside-dir
 *            broken -> nope   pipe (a FIFO)
 *   T/outside.txt   T/outside-dir/x.txt
 */
let T: string;
let ROOT: string;

beforeAll(() => {
  T = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'founderos-files-')));
  ROOT = path.join(T, 'root');
  for (const dir of ['root/A-dir', 'root/z-dir', 'root/.git', 'outside-dir']) mkdirSync(path.join(T, dir), { recursive: true });
  const write = (rel: string, data: string | Buffer) => writeFileSync(path.join(T, rel), data);
  write('root/README.md', '# hi\nsecond line\n');
  write('root/b-file.txt', 'b\n');
  write('root/B-file2.txt', 'b2\n');
  write('root/.hidden', 'h\n');
  write('root/empty.txt', '');
  write('root/utf8.txt', 'héllo ✓ 🚀\n');
  write('root/big.txt', 'line of text\n'.repeat(Math.ceil(600_000 / 13)));
  write('root/image.bin', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2, 3]));
  write('root/A-dir/inner.txt', 'inner\n');
  write('root/.git/HEAD', 'ref: refs/heads/main\n');
  write('outside.txt', 'secret\n');
  write('outside-dir/x.txt', 'x\n');
  const link = (target: string, at: string) => symlinkSync(target, path.join(T, at));
  link('README.md', 'root/link-in');
  link('A-dir', 'root/link-dir');
  link('../outside.txt', 'root/link-out');
  link('../outside-dir', 'root/link-dir-out');
  link('nope', 'root/broken');
  execFileSync('mkfifo', [path.join(ROOT, 'pipe')]);
});

afterAll(() => rmSync(T, { recursive: true, force: true }));

describe('text helpers', () => {
  test('a NUL byte near the start means binary', () => {
    expect(looksBinary(Buffer.from('plain text\n'))).toBe(false);
    expect(looksBinary(Buffer.from([0x50, 0x4b, 0, 4]))).toBe(true);
    expect(looksBinary(Buffer.alloc(0))).toBe(false);
    expect(looksBinary(Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0])]))).toBe(false);
  });

  test('lines are counted the way git counts an added file', () => {
    expect(countLines(Buffer.from(''))).toBe(0);
    expect(countLines(Buffer.from('one\n'))).toBe(1);
    expect(countLines(Buffer.from('one\ntwo\n'))).toBe(2);
    expect(countLines(Buffer.from('one\ntwo'))).toBe(2);
    expect(countLines(Buffer.from('\n\n'))).toBe(2);
  });

  test('text under the cap is whole; over it, cut and marked', () => {
    expect(decodeCapped(Buffer.from('hello'), 10)).toEqual({ text: 'hello', truncated: false });
    expect(decodeCapped(Buffer.from('hello'), 5)).toEqual({ text: 'hello', truncated: false });
    expect(decodeCapped(Buffer.from('hello world'), 5)).toEqual({ text: 'hello', truncated: true });
  });

  test('a cut never lands inside a character', () => {
    const text = 'ab✓cd'; // ✓ is three bytes, at offsets 2..4
    for (const cap of [3, 4]) expect(decodeCapped(Buffer.from(text), cap)).toEqual({ text: 'ab', truncated: true });
    expect(decodeCapped(Buffer.from(text), 5)).toEqual({ text: 'ab✓', truncated: true });
    const rocket = Buffer.from('a🚀'); // four bytes
    for (const cap of [2, 3, 4]) expect(decodeCapped(rocket, cap).text).toBe('a');
  });
});

describe('listDirectory: one level of a workspace', () => {
  const list = (dir: unknown, cap?: number) => listDirectory(ROOT, dir, null, cap);

  test('directories first, then the rest by name; .git is left out', async () => {
    const r = await list('');
    if (!r.ok) throw new Error(r.error);
    expect(r.entries.map((e) => e.name)).toEqual([
      'A-dir',
      'z-dir',
      '.hidden',
      'b-file.txt',
      'B-file2.txt',
      'big.txt',
      'broken',
      'empty.txt',
      'image.bin',
      'link-dir',
      'link-dir-out',
      'link-in',
      'link-out',
      'README.md',
      'utf8.txt',
    ]);
    expect(r.dir).toBe('');
    expect(r.truncated).toBe(false);
    expect(FilesListResultSchema.safeParse(r).success).toBe(true);
  });

  test('each entry has its kind, its path from the root, and a size when it is a file', async () => {
    const r = await list('.');
    if (!r.ok) throw new Error(r.error);
    const by = (name: string) => r.entries.find((e) => e.name === name);
    expect(by('A-dir')).toEqual({ name: 'A-dir', path: 'A-dir', kind: 'dir', ignored: false });
    expect(by('README.md')).toEqual({ name: 'README.md', path: 'README.md', kind: 'file', size: 17, ignored: false });
    expect(by('empty.txt')).toMatchObject({ kind: 'file', size: 0 });
  });

  test('a link says where it leads, and is never followed out of the root', async () => {
    const r = await list('');
    if (!r.ok) throw new Error(r.error);
    const link = (name: string) => r.entries.find((e) => e.name === name);
    expect(link('link-in')).toEqual({ name: 'link-in', path: 'link-in', kind: 'symlink', ignored: false, linkTo: 'file' });
    expect(link('link-dir')).toMatchObject({ kind: 'symlink', linkTo: 'dir' });
    expect(link('link-out')).toMatchObject({ kind: 'symlink', linkTo: 'outside' });
    expect(link('link-dir-out')).toMatchObject({ kind: 'symlink', linkTo: 'outside' });
    expect(link('broken')).toMatchObject({ kind: 'symlink', linkTo: 'missing' });
  });

  test('a FIFO or socket is not something to open, so it is not listed', async () => {
    const r = await list('');
    if (!r.ok) throw new Error(r.error);
    expect(r.entries.some((e) => e.name === 'pipe')).toBe(false);
  });

  test('a folder below the root lists with paths from the root', async () => {
    const r = await list('A-dir');
    expect(r).toMatchObject({ ok: true, dir: 'A-dir', entries: [{ name: 'inner.txt', path: 'A-dir/inner.txt', kind: 'file', size: 6 }] });
    expect(await list('./A-dir/')).toMatchObject({ ok: true, dir: 'A-dir' });
    expect(await list('z-dir')).toMatchObject({ ok: true, entries: [] });
  });

  test('a link to a folder inside the root can be listed, under the name it was asked by', async () => {
    const r = await list('link-dir');
    expect(r).toMatchObject({ ok: true, dir: 'link-dir', entries: [{ name: 'inner.txt', path: 'link-dir/inner.txt' }] });
  });

  test('outside the root is refused: .., an absolute path, a link out', async () => {
    for (const dir of ['..', '../outside-dir', 'A-dir/../..', '/', '/etc', T, path.join(T, 'outside-dir'), 'link-dir-out', 'broken']) {
      expect(await list(dir), String(dir)).toMatchObject({ ok: false });
    }
    for (const dir of [null, 7, { dir: '' }]) expect(await list(dir)).toMatchObject({ ok: false });
  });

  test('a file, or nothing at all, is not a folder', async () => {
    const file = await list('README.md');
    expect(file).toMatchObject({ ok: false });
    if (!file.ok) expect(file.error).toMatch(/not a folder/);
    const missing = await list('nope/deeper');
    expect(missing).toMatchObject({ ok: false });
    if (!missing.ok) expect(missing.error).toMatch(/not there/);
  });

  test('a huge folder is cut at the cap and says so', async () => {
    const r = await list('', 4);
    expect(r).toMatchObject({ ok: true, truncated: true });
    if (r.ok) expect(r.entries.map((e) => e.name)).toEqual(['A-dir', 'z-dir', '.hidden', 'b-file.txt']);
  });

  test('without git, nothing is marked ignored and the result says git was not asked', async () => {
    const r = await list('');
    expect(r).toMatchObject({ ok: true, ignoreChecked: false });
    if (r.ok) expect(r.entries.every((e) => e.ignored === false)).toBe(true);
  });
});

describe('listDirectory: what git ignores', () => {
  let repo: string;
  const gitEnvBase = { PATH: process.env.PATH ?? '', HOME: os.homedir() };
  const gitIn = (cwd: string) => createGit({ exec: createExec(), binary: 'git', env: gitEnvBase, cwd });

  beforeAll(() => {
    repo = path.join(T, 'repo');
    mkdirSync(path.join(repo, 'build'), { recursive: true });
    mkdirSync(path.join(repo, 'src', 'gen'), { recursive: true });
    const run = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        env: { PATH: process.env.PATH ?? '', HOME: os.homedir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    run('init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, '.gitignore'), '*.log\nbuild/\n/src/gen/\n');
    writeFileSync(path.join(repo, 'kept.log'), 'tracked before it was ignored\n');
    run('add', '-f', 'kept.log', '.gitignore');
    writeFileSync(path.join(repo, 'debug.log'), 'x\n');
    writeFileSync(path.join(repo, 'notes with space.log'), 'x\n');
    writeFileSync(path.join(repo, 'app.ts'), 'x\n');
    writeFileSync(path.join(repo, 'build', 'out.js'), 'x\n');
    writeFileSync(path.join(repo, 'src', 'gen', 'types.ts'), 'x\n');
    writeFileSync(path.join(repo, 'src', 'main.ts'), 'x\n');
  });

  test('ignored files and folders are flagged; a tracked file is not, whatever the patterns say', async () => {
    const r = await listDirectory(repo, '', gitIn(repo));
    if (!r.ok) throw new Error(r.error);
    expect(r.ignoreChecked).toBe(true);
    const flags = Object.fromEntries(r.entries.map((e) => [e.name, e.ignored]));
    expect(flags).toEqual({
      build: true,
      src: false,
      '.gitignore': false,
      'app.ts': false,
      'debug.log': true,
      'kept.log': false,
      'notes with space.log': true,
    });
    expect(r.entries.some((e) => e.name === '.git')).toBe(false);
  });

  test('below the root too', async () => {
    const r = await listDirectory(repo, 'src', gitIn(repo));
    if (!r.ok) throw new Error(r.error);
    expect(r.entries.map((e) => [e.path, e.ignored])).toEqual([
      ['src/gen', true],
      ['src/main.ts', false],
    ]);
  });

  test('outside a repository git has no answer, and the listing still comes back', async () => {
    const r = await listDirectory(ROOT, 'A-dir', gitIn(ROOT));
    expect(r).toMatchObject({ ok: true, ignoreChecked: false, entries: [{ name: 'inner.txt', ignored: false }] });
  });
});

describe('readFileText: one file for the viewer', () => {
  const read = (rel: unknown, cap?: number) => readFileText(ROOT, rel, cap);

  test('a text file comes back whole', async () => {
    const r = await read('README.md');
    expect(r).toEqual({ ok: true, path: 'README.md', text: '# hi\nsecond line\n', size: 17, binary: false, truncated: false });
    expect(FileReadResultSchema.safeParse(r).success).toBe(true);
    expect(await read('A-dir/inner.txt')).toMatchObject({ ok: true, path: 'A-dir/inner.txt', text: 'inner\n' });
    expect(await read('empty.txt')).toMatchObject({ ok: true, text: '', size: 0, binary: false, truncated: false });
    expect(await read('utf8.txt')).toMatchObject({ ok: true, text: 'héllo ✓ 🚀\n' });
  });

  test('the cap is 512 KB: a bigger file is cut there and says so', async () => {
    expect(FILE_READ_CAP).toBe(512 * 1024);
    const r = await read('big.txt');
    if (!r.ok) throw new Error(r.error);
    expect(r.truncated).toBe(true);
    expect(r.size).toBeGreaterThan(600_000);
    expect(Buffer.byteLength(r.text)).toBe(FILE_READ_CAP);
    expect(r.text.startsWith('line of text\n')).toBe(true);
  });

  test('a file exactly at the cap is not truncated', async () => {
    expect(await read('README.md', 17)).toMatchObject({ ok: true, truncated: false, text: '# hi\nsecond line\n' });
    expect(await read('README.md', 16)).toMatchObject({ ok: true, truncated: true, text: '# hi\nsecond line' });
  });

  test('a binary file is flagged and its bytes are not sent as text', async () => {
    expect(await read('image.bin')).toEqual({ ok: true, path: 'image.bin', text: '', size: 9, binary: true, truncated: false });
  });

  test('a link inside the root is read; a link out of it never is', async () => {
    expect(await read('link-in')).toMatchObject({ ok: true, path: 'link-in', text: '# hi\nsecond line\n' });
    expect(await read('link-dir/inner.txt')).toMatchObject({ ok: true, text: 'inner\n' });
    for (const rel of ['link-out', 'link-dir-out/x.txt', 'broken']) {
      const r = await read(rel);
      expect(r, rel).toMatchObject({ ok: false });
      expect(JSON.stringify(r)).not.toContain('secret');
    }
  });

  test('.. and absolute paths are refused', async () => {
    for (const rel of ['../outside.txt', 'A-dir/../../outside.txt', path.join(T, 'outside.txt'), '/etc/hosts', path.join(ROOT, 'README.md')]) {
      const r = await read(rel);
      expect(r, rel).toMatchObject({ ok: false });
      expect(JSON.stringify(r)).not.toContain('secret');
    }
  });

  test('a folder, a missing file and a FIFO are honest errors, and the FIFO does not hang', async () => {
    const dir = await read('A-dir');
    expect(dir).toMatchObject({ ok: false });
    if (!dir.ok) expect(dir.error).toMatch(/folder/);
    const root = await read('');
    expect(root).toMatchObject({ ok: false });
    const missing = await read('nope.txt');
    expect(missing).toMatchObject({ ok: false });
    if (!missing.ok) expect(missing.error).toMatch(/not there/);
    const started = Date.now();
    expect(await read('pipe')).toMatchObject({ ok: false });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
