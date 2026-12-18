import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  findParadev,
  groupProjects,
  PARADEV_LIST_ARGS,
  paradevDirs,
  paradevUrl,
  parseParadevList,
  type ParadevRow,
} from '../src/main/workspaces/paradev';
import { WorkspaceProjectSchema } from '../src/shared/workspace-data';

// Written by hand in the shape `paradev ws list --local --json` prints: every
// id, name and path in it is made up.
const FIXTURE = readFileSync(join(__dirname, 'fixtures', 'paradev-ws-list.json'), 'utf8');
const HOME = '/Users/example';
const ID = (n: number) => `5c1d2e3f-0a1b-4c2d-8e3f-00000000000${n}`;

function rows(text = FIXTURE): ParadevRow[] {
  const parsed = parseParadevList(text, HOME);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.rows;
}

describe('the Paradev workspace list command', () => {
  test('is the read-only list of this machine, as JSON', () => {
    expect(PARADEV_LIST_ARGS).toEqual(['ws', 'list', '--local', '--json']);
  });
});

describe('parseParadevList', () => {
  test('keeps the live rows that have a folder, and counts what it dropped', () => {
    const parsed = parseParadevList(FIXTURE, HOME);
    expect(parsed).toMatchObject({ ok: true, total: 12, dropped: { archived: 1, noPath: 2, invalid: 3 } });
    expect(rows().map((r) => r.id)).toEqual([ID(1), ID(2), ID(4), ID(5), ID(7), ID(8)]);
  });

  test('reads the fields the app uses, emoji names included', () => {
    expect(rows()[0]).toEqual({
      id: ID(1),
      name: '🚀 billing webhooks',
      branch: 'feat/billing-webhooks',
      projectId: '11111111-2222-4333-8444-555555555501',
      projectName: 'Atlas API',
      type: 'worktree',
      path: '/Users/example/.paradev/worktrees/atlas-api/billing-webhooks',
      lastActivityAt: 1796860800000,
      sortAt: 1796860800000,
    });
  });

  test('unknown keys, nulls and a field of another type do not break a row', () => {
    const nav = rows().find((r) => r.id === ID(5))!;
    expect(nav).toMatchObject({ name: '🖥️ nav redesign', projectName: 'docs site', type: 'worktree' });
    const session = rows().find((r) => r.id === ID(7))!;
    expect(session).toMatchObject({ projectId: null, projectName: 'Scratch', branch: null, type: 'session' });
    const sparse = rows().find((r) => r.id === ID(8))!;
    expect(sparse).toMatchObject({ name: '🚀 old folder', lastActivityAt: Date.parse('2026-12-02T10:00:00.000Z') });
  });

  test('a row without activity sorts by when it was last updated, and still says activity is unknown', () => {
    const quiet = rows().find((r) => r.id === ID(4))!;
    expect(quiet.lastActivityAt).toBeNull();
    expect(quiet.sortAt).toBe(Date.parse('2026-12-09T23:00:00.000Z'));
  });

  test('a path with a space survives; a relative one is not a folder main can trust', () => {
    expect(rows().find((r) => r.id === ID(4))!.path).toBe('/Users/example/.paradev/worktrees/atlas-api/rate limits');
    expect(rows().some((r) => r.id === ID(9))).toBe(false);
  });

  test('a missing name falls back to the branch, then the folder', () => {
    const text = JSON.stringify([
      { id: 'a1', worktreePath: '/w/one', branch: 'fix/x', name: '  ' },
      { id: 'a2', worktreePath: '/w/two/', name: null },
    ]);
    expect(rows(text).map((r) => [r.name, r.path])).toEqual([
      ['fix/x', '/w/one'],
      ['two', '/w/two'],
    ]);
  });

  test('a ~ path is expanded', () => {
    expect(rows(JSON.stringify([{ id: 'a1', worktreePath: '~/code/x' }]))[0]!.path).toBe('/Users/example/code/x');
  });

  test('an id that could not go in a link is not listed', () => {
    const text = JSON.stringify([
      { id: 'ok-1', worktreePath: '/w/a' },
      { id: '../../etc', worktreePath: '/w/b' },
      { id: 'x?y=1', worktreePath: '/w/c' },
      { id: '', worktreePath: '/w/d' },
      { id: 7, worktreePath: '/w/e' },
    ]);
    const parsed = parseParadevList(text, HOME);
    expect(parsed).toMatchObject({ ok: true, dropped: { invalid: 4 } });
    expect(rows(text).map((r) => r.id)).toEqual(['ok-1']);
  });

  test('a notice printed before the JSON does not hide it', () => {
    const noisy = `A new version is available [1.2.3]\n${FIXTURE}\n`;
    expect(rows(noisy)).toHaveLength(6);
  });

  test('a list wrapped in an object is still a list', () => {
    expect(rows(JSON.stringify({ workspaces: [{ id: 'a1', worktreePath: '/w/a' }] }))).toHaveLength(1);
  });

  test('nothing usable is a reason, never an empty success', () => {
    expect(parseParadevList('', HOME)).toEqual({ ok: false, error: 'it printed nothing' });
    expect(parseParadevList('   \n', HOME)).toEqual({ ok: false, error: 'it printed nothing' });
    expect(parseParadevList('Please log in first', HOME)).toMatchObject({ ok: false });
    expect(parseParadevList('{"error":"unauthorized"}', HOME)).toMatchObject({ ok: false });
    expect(parseParadevList('[', HOME)).toMatchObject({ ok: false });
    const bad = parseParadevList('Please log in first', HOME);
    if (!bad.ok) expect(bad.error).toMatch(/not JSON/);
  });

  test('an empty list is an answer: no workspaces', () => {
    expect(parseParadevList('[]', HOME)).toEqual({
      ok: true,
      rows: [],
      total: 0,
      dropped: { archived: 0, noPath: 0, invalid: 0 },
    });
  });
});

describe('groupProjects', () => {
  const there = new Set([
    '/Users/example/.paradev/worktrees/atlas-api/billing-webhooks',
    '/Users/example/code/atlas-api',
    '/Users/example/.paradev/worktrees/atlas-api/rate limits',
    '/Users/example/.paradev/worktrees/docs-site/nav-redesign',
    '/Users/example/scratch',
  ]);
  const projects = () => groupProjects(rows(), (p) => there.has(p));

  test('projects are sorted by name, whatever their case', () => {
    expect(projects().map((p) => p.name)).toEqual(['Atlas API', 'docs site', 'Scratch', 'Zeta Tools']);
  });

  test('a project lists its workspaces, most recent activity first', () => {
    const atlas = projects()[0]!;
    expect(atlas.id).toBe('11111111-2222-4333-8444-555555555501');
    expect(atlas.workspaces.map((w) => w.name)).toEqual(['🚀 billing webhooks', '💻 rate limits', '💻 main checkout']);
  });

  test('each workspace carries what the UI draws and where it is', () => {
    expect(projects()[0]!.workspaces[0]).toEqual({
      id: ID(1),
      name: '🚀 billing webhooks',
      projectId: '11111111-2222-4333-8444-555555555501',
      projectName: 'Atlas API',
      branch: 'feat/billing-webhooks',
      path: '/Users/example/.paradev/worktrees/atlas-api/billing-webhooks',
      type: 'worktree',
      exists: true,
      lastActivityAt: 1796860800000,
    });
  });

  test('exists is what is on disk now', () => {
    const zeta = projects().find((p) => p.name === 'Zeta Tools')!;
    expect(zeta.workspaces.map((w) => w.exists)).toEqual([false]);
  });

  test('rows without a project id are grouped under their project name', () => {
    const scratch = projects().find((p) => p.name === 'Scratch')!;
    expect(scratch.id).toBe('name:Scratch');
    expect(scratch.workspaces[0]).toMatchObject({ projectId: null, projectName: 'Scratch', branch: null });
  });

  test('every project has the shape that crosses IPC', () => {
    for (const p of projects()) expect(WorkspaceProjectSchema.safeParse(p).success).toBe(true);
  });

  test('equal activity keeps the order the CLI gave', () => {
    const same = rows(
      JSON.stringify([
        { id: 'b', worktreePath: '/w/b', name: 'b', projectName: 'P', lastActivityAt: 5 },
        { id: 'a', worktreePath: '/w/a', name: 'a', projectName: 'P', lastActivityAt: 5 },
      ]),
    );
    expect(groupProjects(same, () => true)[0]!.workspaces.map((w) => w.id)).toEqual(['b', 'a']);
  });
});

describe('paradevUrl: the link main builds from its own record', () => {
  test('is the workspace deep link', () => {
    expect(paradevUrl(ID(1))).toBe(`paradev://v2-workspace/${ID(1)}`);
  });

  test('refuses anything that is not a plain id', () => {
    expect(() => paradevUrl('../x')).toThrow();
    expect(() => paradevUrl('a b')).toThrow();
    expect(() => paradevUrl('https://evil.example')).toThrow();
    expect(() => paradevUrl('')).toThrow();
  });
});

describe('finding the CLI', () => {
  test('looks on the login PATH, then where Paradev installs its shims', () => {
    const dirs = paradevDirs('/x/bin:/opt/homebrew/bin', HOME);
    expect(dirs[0]).toBe('/x/bin');
    expect(dirs).toContain('/Users/example/.paradev/bin');
    expect(dirs).toContain('/Users/example/.superset/bin');
    expect(new Set(dirs).size).toBe(dirs.length);
    expect(paradevDirs(null, HOME)).toContain('/Users/example/.superset/bin');
  });

  test('prefers `paradev`, and takes the older `superset` when that is all there is', () => {
    const has = (...paths: string[]) => (p: string) => paths.includes(p);
    expect(findParadev(['/a', '/b'], has('/a/superset', '/b/paradev'))).toBe('/b/paradev');
    expect(findParadev(['/a', '/b'], has('/b/superset'))).toBe('/b/superset');
    expect(findParadev(['/a', '/b'], has())).toBeNull();
  });
});
