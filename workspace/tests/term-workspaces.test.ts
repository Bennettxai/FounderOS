import { describe, expect, test } from 'vitest';
import type { Workspace as ListedWorkspace, WorkspacesResult } from '../src/shared/workspace-data';
import {
  canOpen,
  cwdFor,
  filterWorkspaces,
  groupByProject,
  listWorkspaces,
  mergeWorkspaces,
  pickWorkspace,
  THIS_MAC,
  THIS_MAC_ID,
  workspacesFromList,
  type Workspace,
} from '../src/renderer/terminal/workspaces';

const HOME = '/Users/b';
const REPO = '/Users/b/Desktop/FounderOS/FounderOS';

type Listed = Extract<WorkspacesResult, { ok: true }>;

const listed = (over: Partial<ListedWorkspace> & { id: string }): ListedWorkspace => ({
  name: over.id,
  projectId: 'p1',
  projectName: 'Alpha',
  branch: 'main',
  path: `/work/${over.id}`,
  type: 'worktree',
  exists: true,
  lastActivityAt: null,
  ...over,
});

const builtin = (id: 'home' | 'repo', path: string, exists = true): ListedWorkspace => ({
  id,
  name: id === 'home' ? 'Home' : 'FounderOS',
  projectId: null,
  projectName: 'Built in',
  branch: null,
  path,
  type: 'builtin',
  exists,
  lastActivityAt: null,
});

const result = (over: Partial<Listed> = {}): Listed => ({
  ok: true,
  source: 'paradev',
  paradevError: null,
  worktreeError: null,
  builtins: [builtin('home', HOME), builtin('repo', REPO)],
  projects: [
    { id: 'p1', name: 'Alpha', workspaces: [listed({ id: 'a1', name: '💻 first' }), listed({ id: 'a2', type: 'local', branch: null })] },
    { id: 'p2', name: 'Beta', workspaces: [listed({ id: 'b1', projectId: 'p2', projectName: 'Beta', exists: false })] },
  ],
  fetchedAt: '2026-01-01T00:00:00.000Z',
  ms: 12,
  ...over,
});

describe('listWorkspaces: what TERMINAL can work in before the list has answered', () => {
  test('Home and the FounderOS repo, in that order, both under This Mac', () => {
    expect(listWorkspaces({ home: HOME, repoPath: REPO })).toEqual([
      { id: 'home', name: 'Home', projectId: THIS_MAC_ID, projectName: THIS_MAC, cwd: 'home', path: HOME, type: 'builtin' },
      { id: 'repo', name: 'FounderOS', projectId: THIS_MAC_ID, projectName: THIS_MAC, cwd: 'repo', path: REPO, type: 'builtin' },
    ]);
  });

  test('only Home when no FounderOS checkout was found', () => {
    const list = listWorkspaces({ home: HOME, repoPath: null });
    expect(list.map((w) => w.id)).toEqual(['home']);
  });

  test('every workspace has its own id', () => {
    const ids = listWorkspaces({ home: HOME, repoPath: REPO }).map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('cwdFor: where a workspace\'s terminals start', () => {
  test('the two built-ins keep the fixed choices main already knows', () => {
    expect(cwdFor({ id: 'home', type: 'builtin', path: HOME })).toBe('home');
    expect(cwdFor({ id: 'repo', type: 'builtin', path: REPO })).toBe('repo');
  });

  test('a listed workspace starts in its own folder, named by the exact path main handed out', () => {
    expect(cwdFor({ id: 'a1', type: 'worktree', path: '/work/a1' })).toEqual({ root: '/work/a1' });
    expect(cwdFor({ id: 'x', type: 'local', path: '/work/with space/x' })).toEqual({ root: '/work/with space/x' });
  });

  test('a listed workspace that happens to be called home is still a folder, not the built-in', () => {
    expect(cwdFor({ id: 'home', type: 'worktree', path: '/work/home' })).toEqual({ root: '/work/home' });
  });
});

describe('workspacesFromList: the data layer\'s answer as sidebar rows', () => {
  test('the built-ins first under This Mac, then every project\'s workspaces in the order given', () => {
    const list = workspacesFromList(result());
    expect(list.map((w) => [w.id, w.projectId, w.projectName])).toEqual([
      ['home', THIS_MAC_ID, THIS_MAC],
      ['repo', THIS_MAC_ID, THIS_MAC],
      ['a1', 'p1', 'Alpha'],
      ['a2', 'p1', 'Alpha'],
      ['b1', 'p2', 'Beta'],
    ]);
  });

  test('a listed workspace carries its folder, branch, type, whether it is there, and who listed it', () => {
    const [, , a1, a2, b1] = workspacesFromList(result());
    expect(a1).toEqual({
      id: 'a1',
      name: '💻 first',
      projectId: 'p1',
      projectName: 'Alpha',
      cwd: { root: '/work/a1' },
      path: '/work/a1',
      branch: 'main',
      type: 'worktree',
      exists: true,
      listedBy: 'paradev',
    });
    expect(a2).toMatchObject({ type: 'local', branch: null, cwd: { root: '/work/a2' } });
    expect(b1).toMatchObject({ exists: false });
  });

  test('the built-ins keep their fixed terminal folders and are never Paradev\'s', () => {
    const [home, repo] = workspacesFromList(result());
    expect(home).toMatchObject({ cwd: 'home', path: HOME, type: 'builtin', exists: true });
    expect(repo).toMatchObject({ cwd: 'repo', path: REPO, type: 'builtin', exists: true });
    expect(home?.listedBy).toBeUndefined();
    expect(repo?.listedBy).toBeUndefined();
  });

  test('the git fallback\'s rows say so: they cannot be opened in Paradev', () => {
    const list = workspacesFromList(result({ source: 'git-worktree' }));
    expect(list.filter((w) => w.listedBy).map((w) => w.listedBy)).toEqual(['git-worktree', 'git-worktree', 'git-worktree']);
  });

  test('two projects with the same name stay two groups (the data layer keys them by id)', () => {
    const list = workspacesFromList(
      result({
        projects: [
          { id: 'p1', name: 'Same', workspaces: [listed({ id: 'a1' })] },
          { id: 'p2', name: 'Same', workspaces: [listed({ id: 'b1' })] },
        ],
      }),
    );
    expect(groupByProject(list).map((g) => [g.id, g.projectName, g.workspaces.map((w) => w.id)])).toEqual([
      [THIS_MAC_ID, THIS_MAC, ['home', 'repo']],
      ['p1', 'Same', ['a1']],
      ['p2', 'Same', ['b1']],
    ]);
  });

  test('an id listed twice is drawn once (each id is the key of one pane store)', () => {
    const list = workspacesFromList(
      result({ projects: [{ id: 'p1', name: 'Alpha', workspaces: [listed({ id: 'a1' }), listed({ id: 'a1', name: 'again' }), listed({ id: 'home' })] }] }),
    );
    expect(list.map((w) => w.id)).toEqual(['home', 'repo', 'a1']);
  });

  test('no projects: just the built-ins', () => {
    expect(workspacesFromList(result({ source: 'none', projects: [] })).map((w) => w.id)).toEqual(['home', 'repo']);
  });
});

describe('pickWorkspace: which one is on show', () => {
  const list = listWorkspaces({ home: HOME, repoPath: REPO });

  test('the one asked for', () => {
    expect(pickWorkspace(list, 'repo')?.id).toBe('repo');
  });

  test('the first when the one asked for is gone, or none was', () => {
    expect(pickWorkspace(list, 'nope')?.id).toBe('home');
    expect(pickWorkspace(list, null)?.id).toBe('home');
  });

  test('null when there are none', () => {
    expect(pickWorkspace([], 'home')).toBeNull();
  });

  test('never one that cannot be opened: the first that can stands in', () => {
    const rows = workspacesFromList(result());
    const open = (w: Workspace) => canOpen(w, false);
    expect(pickWorkspace(rows, 'b1', open)?.id).toBe('home');
    expect(pickWorkspace(rows, 'a2', open)?.id).toBe('a2');
    expect(pickWorkspace([rows[4]!], 'b1', open)).toBeNull();
  });
});

describe('canOpen: a workspace whose folder is missing', () => {
  const [home, , , , missing] = workspacesFromList(result());

  test('a folder that is there can be opened', () => {
    expect(canOpen(home!, false)).toBe(true);
  });

  test('a missing folder cannot', () => {
    expect(canOpen(missing!, false)).toBe(false);
  });

  test('unless it still has terminals here: they have to stay reachable', () => {
    expect(canOpen(missing!, true)).toBe(true);
  });

  test('a hand-made workspace that does not say is taken to be there', () => {
    expect(canOpen({ id: 'x', name: 'x', projectName: 'p', cwd: 'home', path: '/x' }, false)).toBe(true);
  });
});

describe('groupByProject: the sidebar lists workspaces under their project', () => {
  const w = (id: string, projectName: string): Workspace => ({ id, name: id, projectName, cwd: 'home', path: `/${id}` });

  test('one group per project, in first-seen order, workspaces in list order', () => {
    const groups = groupByProject([w('a', 'one'), w('b', 'two'), w('c', 'one')]);
    expect(groups.map((g) => [g.projectName, g.workspaces.map((x) => x.id)])).toEqual([
      ['one', ['a', 'c']],
      ['two', ['b']],
    ]);
  });

  test('a group without a project id is keyed by its name', () => {
    expect(groupByProject([w('a', 'one')]).map((g) => g.id)).toEqual(['name:one']);
  });

  test('nothing in, nothing out', () => {
    expect(groupByProject([])).toEqual([]);
  });
});

describe('filterWorkspaces: the search field', () => {
  const rows = workspacesFromList(
    result({
      projects: [
        { id: 'p1', name: 'Alpha Site', workspaces: [listed({ id: 'a1', name: '💻 Fix Login', branch: 'fix/login-loop' }), listed({ id: 'a2', name: 'Main', branch: 'main' })] },
        { id: 'p2', name: 'Beta', workspaces: [listed({ id: 'b1', name: 'Docs pass', branch: null })] },
      ],
    }),
  );
  const ids = (query: string) => filterWorkspaces(rows, query).map((w) => w.id);

  test('an empty or blank query keeps everything, as the same list', () => {
    expect(filterWorkspaces(rows, '')).toBe(rows);
    expect(filterWorkspaces(rows, '   ')).toBe(rows);
  });

  test('by workspace name, whatever the case', () => {
    expect(ids('LOGIN')).toEqual(['a1']);
    expect(ids('docs')).toEqual(['b1']);
  });

  test('by project name: every workspace of a matching project', () => {
    expect(ids('alpha')).toEqual(['a1', 'a2']);
  });

  test('by branch name', () => {
    expect(ids('fix/login')).toEqual(['a1']);
    expect(ids('loop')).toEqual(['a1']);
  });

  test('every word has to match somewhere', () => {
    expect(ids('alpha main')).toEqual(['a2']);
    expect(ids('alpha docs')).toEqual([]);
  });

  test('the built-ins are found by name too', () => {
    expect(ids('home')).toEqual(['home']);
    expect(ids('this mac')).toEqual(['home', 'repo']);
  });

  test('a name is matched past its leading emoji', () => {
    expect(ids('fix')).toEqual(['a1']);
  });

  test('nothing matches: nothing', () => {
    expect(ids('zzz')).toEqual([]);
  });
});

describe('mergeWorkspaces: a fresh list takes the place of the last one', () => {
  const first = workspacesFromList(result());
  const never = () => false;

  test('an unchanged list is the very same array, so nothing redraws', () => {
    const again = workspacesFromList(result());
    expect(again).not.toBe(first);
    expect(mergeWorkspaces(first, again, never)).toBe(first);
  });

  test('a row that did not change keeps its object; one that did is replaced', () => {
    const next = workspacesFromList(
      result({
        projects: [
          { id: 'p1', name: 'Alpha', workspaces: [listed({ id: 'a1', name: '💻 first' }), listed({ id: 'a2', type: 'local', branch: 'moved' })] },
          { id: 'p2', name: 'Beta', workspaces: [listed({ id: 'b1', projectId: 'p2', projectName: 'Beta', exists: false })] },
        ],
      }),
    );
    const merged = mergeWorkspaces(first, next, never);
    expect(merged).not.toBe(first);
    expect(merged[2]).toBe(first[2]);
    expect(merged[3]).not.toBe(first[3]);
    expect(merged[3]).toMatchObject({ id: 'a2', branch: 'moved' });
    // A workspace's terminal folder stays the same object, so what is built from it is not rebuilt.
    expect(merged[2]?.cwd).toBe(first[2]?.cwd);
  });

  test('a workspace the list dropped goes', () => {
    const next = workspacesFromList(result({ projects: [{ id: 'p1', name: 'Alpha', workspaces: [listed({ id: 'a2', type: 'local', branch: null })] }] }));
    expect(mergeWorkspaces(first, next, never).map((w) => w.id)).toEqual(['home', 'repo', 'a2']);
  });

  test('but one with terminals open here stays, marked as no longer listed, beside its project', () => {
    const next = workspacesFromList(
      result({
        projects: [
          { id: 'p1', name: 'Alpha', workspaces: [listed({ id: 'a2', type: 'local', branch: null })] },
          { id: 'p2', name: 'Beta', workspaces: [listed({ id: 'b1', projectId: 'p2', projectName: 'Beta', exists: false })] },
        ],
      }),
    );
    const merged = mergeWorkspaces(first, next, (id) => id === 'a1');
    expect(merged.map((w) => [w.id, w.unlisted ?? false])).toEqual([
      ['home', false],
      ['repo', false],
      ['a2', false],
      ['a1', true],
      ['b1', false],
    ]);
  });

  test('a kept workspace whose whole project is gone goes to the end', () => {
    const next = workspacesFromList(result({ projects: [{ id: 'p1', name: 'Alpha', workspaces: [listed({ id: 'a1', name: '💻 first' })] }] }));
    const merged = mergeWorkspaces(first, next, (id) => id === 'b1');
    expect(merged.map((w) => w.id)).toEqual(['home', 'repo', 'a1', 'b1']);
    expect(merged[3]).toMatchObject({ unlisted: true, projectName: 'Beta' });
  });

  test('a kept workspace that is listed again is an ordinary row again', () => {
    const without = workspacesFromList(result({ projects: [] }));
    const kept = mergeWorkspaces(first, without, (id) => id === 'a1');
    expect(kept.find((w) => w.id === 'a1')?.unlisted).toBe(true);
    const back = mergeWorkspaces(kept, workspacesFromList(result()), (id) => id === 'a1');
    expect(back.find((w) => w.id === 'a1')?.unlisted).toBeUndefined();
  });

  test('a kept workspace stays kept from one read to the next, as the same object', () => {
    const without = workspacesFromList(result({ projects: [] }));
    const kept = mergeWorkspaces(first, without, (id) => id === 'a1');
    expect(mergeWorkspaces(kept, workspacesFromList(result({ projects: [] })), (id) => id === 'a1')).toBe(kept);
  });

  test('the config\'s Home is replaced by the data layer\'s without changing what it is', () => {
    const boot = listWorkspaces({ home: HOME, repoPath: REPO });
    const merged = mergeWorkspaces(boot, workspacesFromList(result({ projects: [] })), never);
    expect(merged.map((w) => [w.id, w.cwd, w.exists])).toEqual([
      ['home', 'home', true],
      ['repo', 'repo', true],
    ]);
  });
});
