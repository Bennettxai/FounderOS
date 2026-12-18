import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCompanyMemory } from '../src/main/company-memory';
import { OptimalMapResultSchema } from '../src/shared/optimal-map';

let home: string;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'atlas-')));
  await mkdir(join(home, 'FounderOS', 'FounderOS'), { recursive: true });
  await writeFile(join(home, 'FounderOS', 'FounderOS/OFFERS.md'), '# Plans');
  await mkdir(join(home, 'founderos-agent/brain-store/people'), { recursive: true });
  await mkdir(join(home, 'founderos-agent/brain-store/org'));
  await writeFile(join(home, 'founderos-agent/brain-store/org/pillar-demo.md'), '---\ntitle: Ops\nkind: pillar\ngenerated: founderos\n---\n\n## Roster\n\n- [[eve]]\n');
  await writeFile(join(home, 'founderos-agent/brain-store/people/eve.md'), '---\ntitle: Eve\nkind: person\ngenerated: founderos\n---\n');
});
afterEach(() => rm(home, { recursive: true, force: true }));

test('presents available company trees with honest warnings if engine or network is offline', async () => {
  const fetcher = vi.fn(async () => { throw new Error('offline'); });
  const show = vi.fn();
  const memory = createCompanyMemory({ home, repo: join(home,'missing'), baseUrl: 'https://example.org', fetcher, show });
  const result = OptimalMapResultSchema.parse(await memory.read());
  if (!result.ok) throw new Error(result.error);
  expect(result.partial).toBe(true);
  expect(result.warnings?.join(' ')).toMatch(/engine/i);
  const source = result.workspaces.find(w => w.source === 'knowledge')!;
  const file = source.nodes.find(n => n.path === 'people/eve.md')!;
  const org = result.workspaces.find(w => w.source === 'organization')!;
  expect(org.edges.some(e => e.target === file.id && e.kind === 'links')).toBe(true);
  expect(JSON.stringify(result)).not.toContain(home);
  expect((await memory.reveal(file.id)).ok).toBe(true);
  expect(show).toHaveBeenCalledWith(join(home,'founderos-agent/brain-store/people/eve.md'));
  show.mockImplementationOnce(() => { throw new Error('Finder error at ' + home); });
  const failure = await memory.reveal(file.id);
  expect(failure.ok).toBe(false);
  expect(JSON.stringify(failure)).not.toContain(home);
  expect((await memory.reveal('../private')).ok).toBe(false);
  await rm(join(home,'founderos-agent/brain-store/people/eve.md'));
  await symlink(join(home,'FounderOS/FounderOS/OFFERS.md'), join(home,'founderos-agent/brain-store/people/eve.md'));
  expect((await memory.reveal(file.id)).ok).toBe(false);
  expect(show).toHaveBeenCalledTimes(2);
});

test('a stalled Drive read leaves other sources available with a warning', async () => {
  const root = join(home, 'Google Drive/My Drive/FounderOS');
  await mkdir(root, { recursive: true });
  const read = fs.readdir;
  const spy = vi.spyOn(fs, 'readdir').mockImplementation(((...args: Parameters<typeof read>) =>
    args[0] === root ? new Promise(() => {}) : read(...args)) as typeof read);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const memory = createCompanyMemory({ home, repo: join(home,'missing'), baseUrl: 'https://example.org',
      fetcher: async () => { throw Error('offline'); }, show() {} });
    const result = memory.read();
    await vi.waitFor(() => expect(spy.mock.calls.some(([p]) => p === root)).toBe(true));
    await vi.advanceTimersByTimeAsync(20_000);
    const snapshot = await result;
    if (!snapshot.ok) throw Error(snapshot.error);
    expect(snapshot.workspaces.some(w => w.source === 'knowledge')).toBe(true);
    expect(snapshot.warnings?.join(' ')).toMatch(/Drive/);
  } finally { spy.mockRestore(); vi.useRealTimers(); }
}, 2200);

test('offer links follow the actual source when the repository supplies the fallback', async () => {
  const repo = join(home, 'repo');
  await mkdir(join(repo, 'encoded-businesses/FounderOS'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  await writeFile(join(home, 'FounderOS/FounderOS/OFFERS.md'), '');
  await writeFile(join(repo, 'encoded-businesses/FounderOS/OFFERS.md'), '## The ladder\n\n| Offer | Price |\n|---|---|\n| Test plan | Free |');
  const result = await createCompanyMemory({ home, repo, baseUrl:'https://example.org',
    fetcher: async () => { throw Error('offline'); }, show() {} }).read();
  if (!result.ok) throw Error(result.error);
  const file = result.workspaces.find(w => w.source === 'repository')!.nodes.find(n => n.path?.endsWith('OFFERS.md'))!;
  const dir = result.workspaces.find(w => w.source === 'organization')!;
  const offer = dir.nodes.find(n => n.title === 'Test plan')!;
  expect(offer.path).toBe(file.path);
  expect(dir.edges).toContainEqual({ source: offer.id, target: file.id, kind: 'links' });
});
