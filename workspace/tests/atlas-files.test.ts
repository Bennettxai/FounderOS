import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, promises as fs, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { scanAtlasFiles, type AtlasRoot } from '../src/main/atlas-files';
import { OptimalMapResultSchema } from '../src/shared/optimal-map';

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'atlas-test-'))); });
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });
const spec = (source: AtlasRoot['source'] = 'company'): AtlasRoot => ({ name: 'Company', source, root });
function write(rel: string, body = '') {
  const target = path.join(root, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, body);
}

test('indexes every folder and file, with stable source-specific IDs and actual parent links', async () => {
  write('Sales/West/Launch.md', 'prose must stay local');
  write('Sales/West/Deck.pdf');
  write('Logo.png');
  mkdirSync(path.join(root, 'Empty'));
  const { workspace, warnings } = await scanAtlasFiles(spec());
  expect(warnings).toEqual([]);
  expect(workspace).toMatchObject({ name: 'Company', source: 'company', total: 7 });
  expect(OptimalMapResultSchema.safeParse({
    ok: true, partial: false, fetchedAt: new Date().toISOString(), workspaces: [workspace], warnings,
  }).success).toBe(true);
  const node = (rel?: string) => workspace.nodes.find(n => n.path === rel)!;
  expect(node()).toMatchObject({ kind: 'workspace', title: 'Company' });
  expect(node('Empty')).toMatchObject({ kind: 'folder' });
  expect(node('Sales/West')).toMatchObject({ kind: 'folder', folder: 'Sales' });
  expect(node('Sales/West/Deck.pdf')).toMatchObject({ kind: 'document', folder: 'Sales' });
  expect(node('Logo.png')).toMatchObject({ kind: 'file' });
  expect(node('Sales/West/Launch.md')).toMatchObject({
    kind: 'markdown', folder: 'Sales', modifiedAt: statSync(path.join(root, 'Sales/West/Launch.md')).mtime.toISOString(),
  });
  expect(workspace.edges).toHaveLength(6);
  for (const n of workspace.nodes.slice(1)) {
    const parent = n.path!.split('/').slice(0, -1).join('/') || undefined;
    expect(workspace.edges).toContainEqual({ source: node(parent).id, target: n.id, kind: 'contains' });
  }
  const ids = workspace.nodes.map(n => n.id);
  expect(ids.every(id => /^[a-f0-9]{64}$/.test(id))).toBe(true);
  expect((await scanAtlasFiles(spec())).workspace.nodes.map(n => n.id)).toEqual(ids);
  expect((await scanAtlasFiles(spec('folder'))).workspace.nodes.every(n => !ids.includes(n.id))).toBe(true);
  expect(JSON.stringify(workspace)).not.toContain(root);
  expect(JSON.stringify(workspace)).not.toContain('prose must stay local');
});

test('resolves unique, in-scope Markdown links and never sends the heading or source text', async () => {
  write('Topics/Start.md', [
    '[[Launch Plan#Agenda|our plan]] [[Sales/launch-plan.md]] [[Start]]',
    '[deck](../Sales/Deck%20One.md#cost) [same](../Sales/Deck%20One.md) [[Internal heading]]',
    '[[Duplicate]] [external](https://example.test/Trap.md) [escape](../../Trap.md) [bad](%2)',
    '`[[Trap]]` <!-- [[Trap]] -->', '~~~ts', '[[Trap]]', '~~~', '```', '[code](../Trap.md)', '```',
  ].join('\n'));
  write('Sales/launch-plan.md');
  write('Sales/Deck One.md');
  write('Other.md', '# Internal heading\n');
  write('A/Duplicate.md');
  write('B/Duplicate.md');
  write('Trap.md');
  const { workspace } = await scanAtlasFiles(spec('knowledge'));
  const id = (rel: string) => workspace.nodes.find(n => n.path === rel)!.id;
  const links = workspace.edges.filter(e => e.kind === 'links');
  expect(links).toHaveLength(3);
  for (const target of ['Sales/launch-plan.md', 'Sales/Deck One.md', 'Other.md']) {
    expect(links).toContainEqual({ source: id('Topics/Start.md'), target: id(target), kind: 'links' });
  }
  expect(JSON.stringify(workspace)).not.toMatch(/Internal heading|example\.test|our plan/);
});

test('links explicitly relative wiki pages even in long notes and ignores multi-line comments and code', async () => {
  write('A/Start.md', [
    '<!--', '[[Hidden]]', '-->', '``[[Code]]``', '    [[Indented]]', 'x\n'.repeat(300_000),
    '%% [[Hidden]] %%', '<code>[[Code]]</code>', '<pre>', '[[Code]]', '</pre>', '\\[[Hidden]]',
    '[[./Sibling]] [[../B/Sibling]]',
  ].join('\n'));
  for (const page of ['A/Sibling', 'B/Sibling', 'Hidden', 'Code', 'Indented']) write(page + '.md');
  const { workspace, warnings } = await scanAtlasFiles(spec('knowledge'));
  expect(workspace.edges.filter(e => e.kind === 'links')
    .map(e => workspace.nodes.find(n => n.id === e.target)?.path).sort()).toEqual(['A/Sibling.md', 'B/Sibling.md']);
  expect(warnings).toEqual([]);
});

test('skips private paths, linked files, caches and databases, while redacting opaque note IDs', async () => {
  for (const rel of [
    '.env.local', '.git/config', 'node_modules/n.md', 'dist/d.md', 'logs/run.md', 'run.log.1',
    'credentials.json', 'secrets/docs.md', 'auth.json', 'tokens.json', 'id_rsa', 'server.key',
    'client.pem', 'db.sqlite-wal', 'usage.db', 'token=abc.md', 'ghp_private.md', 'someone@example.test.md',
    'service-account-prod.json', 'auth.yml', 'authkey.p8', 'keys/root.key', 'backup.env.local', 'vault.kdb',
  ]) write(rel);
  const opaque = 'ab12cd34-1234-5432-a123-123456789abc';
  write('Review--' + opaque + '.md');
  symlinkSync(root, path.join(root, 'loop'));
  symlinkSync(path.join(root, 'credentials.json'), path.join(root, 'readme.md'));
  const { workspace } = await scanAtlasFiles(spec());
  expect(workspace.nodes).toHaveLength(2);
  expect(workspace.nodes[1]).toMatchObject({ kind: 'markdown', title: expect.stringContaining('Review') });
  expect(workspace.nodes[1]?.path).toBeUndefined();
  expect(JSON.stringify(workspace)).not.toContain(opaque);
});

test('ignores a redirected company folder below a legitimate Drive mount', async () => {
  write('Outside/Note.md');
  write('Mounted/My Drive/other.md');
  symlinkSync(path.join(root, 'Mounted'), path.join(root, 'Drive'));
  symlinkSync(path.join(root, 'Outside'), path.join(root, 'Mounted/My Drive/Company'));
  const result = await scanAtlasFiles({ ...spec('drive'), root: path.join(root, 'Drive/My Drive/Company') });
  expect(result.workspace.nodes).toEqual([]);
  expect(result.warnings.length).toBeGreaterThan(0);
});

test('keeps dated notes without exposing contact numbers in paths', async () => {
  write('Calls/+1 (555) 123-4567.md');
  write('5551234567/file.md');
  write('2026-12-16 launch.md');
  const { workspace } = await scanAtlasFiles(spec());
  expect(workspace.nodes.some(n => n.path === '2026-12-16 launch.md')).toBe(true);
  expect(JSON.stringify(workspace)).not.toMatch(/123-4567|5551234567/);
});

test('follows the configured Drive mount only, without opening any file bodies', async () => {
  write('Mounted/My Drive/Company/Start.md', '[[Target]]');
  write('Mounted/My Drive/Company/Target.md');
  symlinkSync(path.join(root, 'Mounted'), path.join(root, 'Drive'));
  symlinkSync(root, path.join(root, 'Mounted/My Drive/Company/escape'));
  const opened = vi.spyOn(fs, 'open');
  const result = await scanAtlasFiles({ ...spec('drive'), root: path.join(root, 'Drive/My Drive/Company') });
  expect(result.warnings).toEqual([]);
  expect(result.workspace.nodes.map(n => n.path)).toEqual([undefined, 'Start.md', 'Target.md']);
  expect(result.workspace.edges.map(e => e.kind)).toEqual(['contains', 'contains']);
  expect(opened).not.toHaveBeenCalled();
});

test('cloud-only notes keep their place and backlinks without opening a placeholder or blocking later files', async () => {
  write('Archive.md', '[[Latest]]');
  write('Latest.md', '[[Archive]]');
  const offline = path.join(root, 'Archive.md');
  const placeholder = statSync(offline);
  placeholder.blocks = 0;
  vi.spyOn(fs, 'lstat').mockResolvedValueOnce(placeholder);
  const opened = vi.spyOn(fs, 'open');
  const { workspace, warnings } = await scanAtlasFiles(spec());
  expect(opened.mock.calls.map(c => c[0])).toEqual([path.join(root, 'Latest.md')]);
  expect(workspace.nodes.map(n => n.path)).toEqual([undefined, 'Archive.md', 'Latest.md']);
  expect(workspace.edges.filter(e => e.kind === 'links')).toEqual([
    { source: workspace.nodes[2]!.id, target: workspace.nodes[1]!.id, kind: 'links' },
  ]);
  expect(warnings.join(' ')).toMatch(/links.*not available locally/i);
});

test('limits repository files to the checkout and reads only branch refs already present', async () => {
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root, env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
  });
  git('init', '-q', '-b', 'main');
  write('src/build/view.ts');
  git('add', 'src/build/view.ts');
  write('.gitignore', 'src/build/\nignored/\n');
  write('ignored/no.md');
  write('notes/new.md');
  write('secrets.json');
  // Only ref names are needed. No commits, remote or network access.
  for (const ref of ['heads/main', 'heads/feat/map', 'remotes/origin/main', 'tags/v1']) {
    write('.git/refs/' + ref, '1'.repeat(40) + '\n');
  }
  write('.git/refs/remotes/origin/HEAD', 'ref: refs/remotes/origin/main\n');
  const { workspace, warnings } = await scanAtlasFiles(spec('repository'));
  expect(warnings).toEqual([]);
  expect(workspace.nodes[0]?.kind).toBe('repository');
  const branches = workspace.nodes.filter(n => n.kind === 'branch');
  expect(branches.map(n => n.path).sort()).toEqual(['refs/heads/feat/map', 'refs/heads/main', 'refs/remotes/origin/main']);
  expect(workspace.nodes.filter(n => n.kind !== 'branch').map(n => n.path).filter(Boolean).sort())
    .toEqual(['notes', 'notes/new.md', 'src', 'src/build', 'src/build/view.ts']);
  expect(workspace.edges).toHaveLength(workspace.nodes.length - 1);
  const nested = await scanAtlasFiles({ ...spec('repository'), root: path.join(root, 'src') });
  expect(nested.warnings.length).toBeGreaterThan(0);
  expect(nested.workspace.nodes).toEqual([]);
});

test('reports unavailable or capped sources without exposing paths or creating orphan links', async () => {
  const missing = await scanAtlasFiles({ ...spec(), root: path.join(root, 'missing') });
  expect(missing.workspace.nodes).toEqual([]);
  expect(missing.warnings.length).toBeGreaterThan(0);
  expect(JSON.stringify(missing)).not.toContain(root);
  write('A.md', '[[B]]');
  write('B.md', '[[A]]');
  const skipped = await scanAtlasFiles(spec(), { maxNodes: 0 });
  expect(skipped.workspace.nodes).toHaveLength(0);
  expect(skipped.warnings.length).toBeGreaterThan(0);
  const limited = await scanAtlasFiles(spec(), { maxNodes: 2 });
  expect(limited.workspace.nodes).toHaveLength(2);
  expect(limited.warnings.length).toBeGreaterThan(0);
  expect(limited.workspace.edges.map(e => e.kind)).toEqual(['contains']);
  const capped = await scanAtlasFiles(spec(), { maxEdges: 2 });
  expect(capped.workspace.edges.map(e => e.kind)).toEqual(['contains', 'contains']);
  expect(capped.warnings.length).toBeGreaterThan(0);
});

test('unresolved references do not crowd out valid edges, and truncated link scans are reported', async () => {
  write('A.md', '[[Missing]] [[Unknown]] [[A]] [[B]]');
  write('B.md', 'x'.repeat(2 * 1024 * 1024) + '[[A]]');
  const { workspace, warnings } = await scanAtlasFiles(spec(), { maxEdges: 3 });
  expect(workspace.edges).toContainEqual({
    source: workspace.nodes.find(n => n.path === 'A.md')!.id,
    target: workspace.nodes.find(n => n.path === 'B.md')!.id,
    kind: 'links',
  });
  expect(warnings.some(w => w.includes('partial'))).toBe(true);
});
