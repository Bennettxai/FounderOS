import { describe, expect, test } from 'vitest';
import type { GitSummaryResult } from '../src/shared/workspace-data';
import {
  hasOpenPanes,
  listNotices,
  listSummary,
  liveTerminals,
  projectInitial,
  rowTitle,
  shortPath,
  sidebarSections,
  statRoots,
  toolbarBranch,
  workspaceIcon,
} from '../src/renderer/terminal/sidebar-model';
import { THIS_MAC, THIS_MAC_ID, type Workspace } from '../src/renderer/terminal/workspaces';

const HOME = '/Users/b';

const home: Workspace = { id: 'home', name: 'Home', projectId: THIS_MAC_ID, projectName: THIS_MAC, cwd: 'home', path: HOME, type: 'builtin', exists: true };
const repo: Workspace = { id: 'repo', name: 'FounderOS', projectId: THIS_MAC_ID, projectName: THIS_MAC, cwd: 'repo', path: `${HOME}/bos`, type: 'builtin', exists: true };
const ws = (id: string, projectId: string, projectName: string, over: Partial<Workspace> = {}): Workspace => ({
  id,
  name: id,
  projectId,
  projectName,
  cwd: { root: `/work/${id}` },
  path: `/work/${id}`,
  branch: 'main',
  type: 'worktree',
  exists: true,
  listedBy: 'paradev',
  ...over,
});

const ALL = [home, repo, ws('a1', 'p1', 'Alpha'), ws('a2', 'p1', 'Alpha', { type: 'local' }), ws('b1', 'p2', 'Beta', { exists: false })];

const sections = (over: Partial<Parameters<typeof sidebarSections>[0]> = {}) =>
  sidebarSections({ workspaces: ALL, query: '', collapsed: [], activeId: 'home', ...over });

describe('sidebarSections: what the sidebar draws', () => {
  test('This Mac with the built-ins, then one section per project, in the order given', () => {
    expect(sections().map((s) => [s.id, s.name, s.builtin, s.count, s.rows.map((w) => w.id)])).toEqual([
      [THIS_MAC_ID, THIS_MAC, true, 2, ['home', 'repo']],
      ['p1', 'Alpha', false, 2, ['a1', 'a2']],
      ['p2', 'Beta', false, 1, ['b1']],
    ]);
  });

  test('a project folded shut keeps its count and draws no rows', () => {
    const [, alpha, beta] = sections({ collapsed: ['p1'] });
    expect(alpha).toMatchObject({ collapsed: true, count: 2, rows: [] });
    expect(beta).toMatchObject({ collapsed: false, count: 1 });
  });

  test('a folded project that holds the workspace on show says so, so its header can stand in for the row', () => {
    const [mac, alpha] = sections({ collapsed: ['p1'], activeId: 'a2' });
    expect(alpha?.holdsActive).toBe(true);
    expect(mac?.holdsActive).toBe(false);
    // Open, the row itself is highlighted, not the header.
    expect(sections({ activeId: 'a2' })[1]?.holdsActive).toBe(false);
  });

  test('This Mac folds like any project', () => {
    expect(sections({ collapsed: [THIS_MAC_ID] })[0]).toMatchObject({ collapsed: true, rows: [], holdsActive: true });
  });

  test('a search keeps the matching rows and drops the sections with none', () => {
    const found = sections({ query: 'alpha' });
    expect(found.map((s) => [s.id, s.count, s.rows.map((w) => w.id)])).toEqual([['p1', 2, ['a1', 'a2']]]);
    expect(sections({ query: 'a2' }).map((s) => [s.id, s.count])).toEqual([['p1', 1]]);
  });

  test('while searching nothing stays folded: a match is never hidden', () => {
    const [alpha] = sections({ query: 'a1', collapsed: ['p1'] });
    expect(alpha).toMatchObject({ collapsed: false, holdsActive: false });
    expect(alpha?.rows.map((w) => w.id)).toEqual(['a1']);
  });

  test('a search that finds nothing: no sections', () => {
    expect(sections({ query: 'zzz' })).toEqual([]);
  });

  test('a collapsed id nobody has any more is ignored', () => {
    expect(sections({ collapsed: ['gone'] }).every((s) => !s.collapsed)).toBe(true);
  });
});

describe('statRoots: the folders whose diff stat is worth asking for', () => {
  test('the rows on show whose folder is there, in order; never Home', () => {
    expect(statRoots(sections())).toEqual([`${HOME}/bos`, '/work/a1', '/work/a2']);
  });

  test('none of a folded project', () => {
    expect(statRoots(sections({ collapsed: ['p1'] }))).toEqual([`${HOME}/bos`]);
    expect(statRoots(sections({ collapsed: [THIS_MAC_ID, 'p1', 'p2'] }))).toEqual([]);
  });

  test('only what a search kept', () => {
    expect(statRoots(sections({ query: 'a2' }))).toEqual(['/work/a2']);
  });

  test('a folder two rows share is asked for once', () => {
    const twice = sidebarSections({ workspaces: [repo, ws('m', 'p1', 'Alpha', { path: `${HOME}/bos`, type: 'local' })], query: '', collapsed: [], activeId: null });
    expect(statRoots(twice)).toEqual([`${HOME}/bos`]);
  });
});

describe('workspaceIcon: the mark in front of a row', () => {
  test('a house for Home', () => {
    expect(workspaceIcon(home)).toBe('home');
  });

  test("a laptop for a project's main checkout, and for the built-in repo", () => {
    expect(workspaceIcon(ws('m', 'p1', 'Alpha', { type: 'local' }))).toBe('main');
    expect(workspaceIcon(repo)).toBe('main');
  });

  test('a branch for a worktree', () => {
    expect(workspaceIcon(ws('w', 'p1', 'Alpha', { type: 'worktree' }))).toBe('branch');
  });

  test('a plain dot for anything else Paradev may call a workspace', () => {
    expect(workspaceIcon(ws('s', 'p1', 'Alpha', { type: 'session' }))).toBe('other');
    expect(workspaceIcon({ cwd: { root: '/x' } })).toBe('other');
  });
});

describe('projectInitial: the letter in a project\'s thumbnail', () => {
  test('the first letter, upper case', () => {
    expect(projectInitial('alpha')).toBe('A');
    expect(projectInitial('  beta')).toBe('B');
  });

  test('a leading emoji comes through whole', () => {
    expect(projectInitial('💻 laptop things')).toBe('💻');
    expect(projectInitial('🖥️ mini things')).toBe('🖥️');
  });

  test('a name with nothing in it still draws something', () => {
    expect(projectInitial('')).toBe('?');
    expect(projectInitial('   ')).toBe('?');
  });
});

describe('shortPath: a folder, short enough for the toolbar', () => {
  test('the home folder becomes ~', () => {
    expect(shortPath(HOME, HOME)).toBe('~');
    expect(shortPath(`${HOME}/Desktop/site`, HOME)).toBe('~/Desktop/site');
  });

  test('a folder outside home stays as it is', () => {
    expect(shortPath('/srv/checkouts/bos', HOME)).toBe('/srv/checkouts/bos');
  });

  test('another user whose name merely starts the same is not home', () => {
    expect(shortPath('/Users/bob/x', HOME)).toBe('/Users/bob/x');
  });

  test('a long path keeps where it starts and where it ends, with the middle left out', () => {
    const long = `${HOME}/.tool/worktrees/project-name/owner-name/a-long-workspace-name`;
    expect(shortPath(long, HOME, 44)).toBe('~/…/owner-name/a-long-workspace-name');
    expect(shortPath(long, HOME, 30)).toBe('~/…/a-long-workspace-name');
    expect(shortPath(long, HOME, 200)).toBe('~/.tool/worktrees/project-name/owner-name/a-long-workspace-name');
  });

  test('outside home the root is kept instead', () => {
    expect(shortPath('/srv/one/two/three/four/the-folder', HOME, 22)).toBe('/…/four/the-folder');
  });

  test('the last folder is never cut, however long', () => {
    expect(shortPath(`${HOME}/a/b/${'x'.repeat(60)}`, HOME, 20)).toBe(`~/…/${'x'.repeat(60)}`);
  });

  test('a short path with few parts is never made longer', () => {
    expect(shortPath(`${HOME}/ab`, HOME, 2)).toBe('~/ab');
    expect(shortPath('/x', HOME, 1)).toBe('/x');
  });
});

describe('listNotices: what the sidebar says about its list', () => {
  const base = { status: 'ready', source: 'paradev', paradevError: null, worktreeError: null, error: null } as const;

  test('nothing to say when Paradev answered with workspaces', () => {
    expect(listNotices(base, 3)).toEqual([]);
  });

  test('loading, before the first answer', () => {
    expect(listNotices({ ...base, status: 'loading', source: null }, 0)).toEqual([{ tone: 'info', text: 'Loading workspaces…' }]);
  });

  test('the first read failed: why, and what is still there', () => {
    expect(listNotices({ ...base, status: 'failed', source: null, error: 'the list broke' }, 0)).toEqual([
      { tone: 'error', text: 'The workspace list could not be read: the list broke. Home and the repo still work.' },
    ]);
  });

  test('Paradev answered with no workspaces', () => {
    expect(listNotices(base, 0)).toEqual([{ tone: 'info', text: 'Paradev lists no workspaces on this Mac.' }]);
  });

  test('the git fallback: why Paradev did not answer, and what is shown instead', () => {
    expect(listNotices({ ...base, source: 'git-worktree', paradevError: 'The Paradev CLI was not found.' }, 2)).toEqual([
      { tone: 'warn', text: "Paradev did not answer: The Paradev CLI was not found. Showing the FounderOS repo's git worktrees instead." },
    ]);
  });

  test('nobody answered: both reasons', () => {
    expect(listNotices({ ...base, source: 'none', paradevError: 'paradev timed out.', worktreeError: 'The FounderOS repo is not at /x.' }, 0)).toEqual([
      { tone: 'warn', text: 'No workspaces could be listed. Paradev: paradev timed out. Git worktrees: The FounderOS repo is not at /x.' },
    ]);
  });

  test('a missing reason is said to be missing, not left as a hole', () => {
    expect(listNotices({ ...base, source: 'git-worktree' }, 1)[0]?.text).toBe(
      "Paradev did not answer: no reason given. Showing the FounderOS repo's git worktrees instead.",
    );
  });

  test('a refresh that failed after a good list: the old list stays, and that is said first', () => {
    expect(listNotices({ ...base, error: 'timed out.' }, 3)).toEqual([
      { tone: 'error', text: 'The last refresh failed: timed out. This is the list from before.' },
    ]);
    expect(listNotices({ ...base, source: 'git-worktree', paradevError: 'x.', error: 'timed out.' }, 3).map((n) => n.tone)).toEqual(['error', 'warn']);
  });

  test('a reason without its full stop gets one', () => {
    expect(listNotices({ ...base, error: 'timed out' }, 3)[0]?.text).toBe('The last refresh failed: timed out. This is the list from before.');
  });
});

describe('listSummary: the line at the foot of the sidebar', () => {
  test('counts and who answered', () => {
    expect(listSummary({ status: 'ready', source: 'paradev' }, { workspaces: 27, projects: 20 })).toBe('27 workspaces in 20 projects · Paradev');
    expect(listSummary({ status: 'ready', source: 'paradev' }, { workspaces: 1, projects: 1 })).toBe('1 workspace in 1 project · Paradev');
    expect(listSummary({ status: 'ready', source: 'git-worktree' }, { workspaces: 3, projects: 1 })).toBe('3 workspaces in 1 project · git worktrees');
  });

  test('nothing listed', () => {
    expect(listSummary({ status: 'ready', source: 'none' }, { workspaces: 0, projects: 0 })).toBe('Built-ins only');
    expect(listSummary({ status: 'ready', source: 'paradev' }, { workspaces: 0, projects: 0 })).toBe('No workspaces · Paradev');
  });

  test('nothing to sum up before a list has arrived', () => {
    expect(listSummary({ status: 'loading', source: null }, { workspaces: 0, projects: 0 })).toBe('');
    expect(listSummary({ status: 'failed', source: null }, { workspaces: 0, projects: 0 })).toBe('');
  });
});

describe('toolbarBranch: the branch the toolbar names', () => {
  const summary = (over: Partial<Extract<GitSummaryResult, { ok: true; isRepo: true }>> = {}): GitSummaryResult => ({
    ok: true,
    isRepo: true,
    branch: 'main',
    detached: false,
    head: '0123456789abcdef0123456789abcdef01234567',
    baseBranch: 'origin/main',
    mergeBase: null,
    ...over,
  });

  test("the list's own word for it comes first, and git is not needed", () => {
    expect(toolbarBranch({ branch: 'feature/x' }, null)).toBe('feature/x');
    expect(toolbarBranch({ branch: 'feature/x' }, summary({ branch: 'other' }))).toBe('feature/x');
  });

  test('a workspace the list gave no branch for takes what git says', () => {
    expect(toolbarBranch({ branch: null }, summary())).toBe('main');
    expect(toolbarBranch({}, summary({ branch: 'desktop-app' }))).toBe('desktop-app');
  });

  test('a detached HEAD is named by its short commit', () => {
    expect(toolbarBranch({}, summary({ branch: null, detached: true }))).toBe('detached at 0123456');
  });

  test('nothing for a folder that is not a repository, a git failure, or no answer yet', () => {
    expect(toolbarBranch({}, null)).toBeNull();
    expect(toolbarBranch({}, { ok: true, isRepo: false, reason: 'Not a git repository.' })).toBeNull();
    expect(toolbarBranch({}, { ok: false, error: 'git did not answer' })).toBeNull();
    expect(toolbarBranch({}, summary({ branch: null, detached: false, head: null }))).toBeNull();
    expect(toolbarBranch({ branch: '  ' }, null)).toBeNull();
  });
});

describe('liveTerminals: how many terminals a workspace has running in this app', () => {
  const term = (id: string) => ({ id, kind: 'terminal', data: { kind: 'terminal' as const, preset: 'shell' as const, cwd: 'home' as const } });
  const tabs: Array<{ panes: Record<string, ReturnType<typeof term>> }> = [{ panes: { a: term('a'), b: term('b') } }, { panes: { c: term('c') } }];

  test('every terminal pane whose process has not ended, across the tabs', () => {
    expect(liveTerminals(tabs, () => false)).toBe(3);
    expect(liveTerminals(tabs, (id) => id === 'b')).toBe(2);
    expect(liveTerminals(tabs, () => true)).toBe(0);
  });

  test('none in a workspace with no tabs', () => {
    expect(liveTerminals([], () => false)).toBe(0);
  });

  test('a pane that is not a terminal is not counted', () => {
    const other = { id: 'd', kind: 'diff', data: { kind: 'diff' } } as unknown as ReturnType<typeof term>;
    expect(liveTerminals([{ panes: { a: term('a'), d: other } }], () => false)).toBe(1);
  });
});

describe('hasOpenPanes: whether a workspace has anything open in this app', () => {
  test('true as soon as one tab holds a pane', () => {
    expect(hasOpenPanes([{ panes: {} }, { panes: { a: {} } }])).toBe(true);
  });

  test('false with no tabs, or only empty ones, or no store at all', () => {
    expect(hasOpenPanes([])).toBe(false);
    expect(hasOpenPanes([{ panes: {} }])).toBe(false);
    expect(hasOpenPanes(undefined)).toBe(false);
  });
});

describe('rowTitle: what hovering a row says', () => {
  test('the name, the branch and the folder with home as ~', () => {
    expect(rowTitle(ws('a1', 'p1', 'Alpha', { name: 'Feature', branch: 'feature/x', path: `${HOME}/work/a1` }), HOME)).toBe('Feature\nfeature/x\n~/work/a1');
  });

  test('no branch line when none is known', () => {
    expect(rowTitle(home, HOME)).toBe('Home\n~');
  });

  test('a missing folder is said', () => {
    expect(rowTitle(ws('b1', 'p2', 'Beta', { exists: false, branch: null }), HOME)).toBe('b1\n/work/b1\nThis folder is missing.');
  });

  test('so is a workspace the list has dropped', () => {
    expect(rowTitle(ws('a1', 'p1', 'Alpha', { branch: null, unlisted: true }), HOME)).toBe(
      'a1\n/work/a1\nNo longer listed. It stays here while its terminals are open.',
    );
  });
});
