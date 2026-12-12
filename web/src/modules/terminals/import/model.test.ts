import { describe, expect, it } from 'vitest';
import {
  commitIds,
  countLine,
  defaultTicks,
  groupBySource,
  mainMessage,
  previewState,
  projectsWithScripts,
  skippedByReason,
  sourceLabel,
  toggle,
  type ImportPreview,
  type ImportRow,
} from './model';

/** T-41 (web half): the review sheet's grouping and starting ticks (CR76). */

const P1 = '0193a1b2-0000-7000-8000-000000000001';
const P2 = '0193a1b2-0000-7000-8000-000000000002';
const P3 = '0193a1b2-0000-7000-8000-000000000003';
const W1 = '0193a1b2-0000-7000-8000-000000000011';
const W2 = '0193a1b2-0000-7000-8000-000000000012';
const W3 = '0193a1b2-0000-7000-8000-000000000013';
const W4 = '0193a1b2-0000-7000-8000-000000000014';
const W5 = '0193a1b2-0000-7000-8000-000000000015';
const PR = '0193a1b2-0000-7000-8000-000000000021';

const ROWS: ImportRow[] = [
  { id: P1, kind: 'project', source: 'paradev-v2', label: 'Launch site', detail: '/Users/x/code/launch', checked: true, commands: [{ phase: 'setup', command: 'npm ci', file: '.paradev/config.json' }] },
  { id: P2, kind: 'project', source: 'paradev-v2', label: 'Old thing', detail: '/Users/x/code/old', checked: false, reason: 'deleted' },
  { id: P3, kind: 'project', source: 'orca', label: 'Docs', detail: '/Users/x/code/docs', checked: true },
  { id: W1, kind: 'workspace', source: 'paradev-v2', label: 'hero-copy', detail: '/Users/x/wt/hero', checked: true, project: P1 },
  { id: W2, kind: 'workspace', source: 'paradev-v2', label: 'old-branch', detail: '/Users/x/wt/old', checked: false, reason: 'archived', project: P1 },
  { id: W3, kind: 'workspace', source: 'disk', label: 'stray', detail: '/Users/x/wt/stray', checked: false, untracked: true, project: P1 },
  // Main forgot CR76 on this one: the page still starts it unticked.
  { id: W4, kind: 'workspace', source: 'disk', label: 'stray-2', detail: '/Users/x/wt/stray2', checked: true, project: P3 },
  // Under a deleted project: saving it would bring the project along.
  { id: W5, kind: 'workspace', source: 'paradev-v2', label: 'gone-main', detail: '/Users/x/code/old', checked: true, project: P2 },
  { id: PR, kind: 'preset', source: 'paradev-v2', label: 'Claude Code', detail: 'claude --model opus', checked: true },
];

const PREVIEW: ImportPreview = {
  sources: [
    { source: 'disk', found: { projects: 0, workspaces: 3, presets: 0 }, skipped: [{ reason: 'detached' }] },
    { source: 'paradev-v2', found: { projects: 2, workspaces: 3, presets: 2 }, skipped: [{ reason: 'deleted' }, { reason: 'archived' }, { reason: 'bypass_flag' }] },
    { source: 'orca', found: { projects: 1, workspaces: 0, presets: 0 }, skipped: [{ reason: 'archived' }] },
    { source: 'paradev-v1', found: { projects: 0, workspaces: 0, presets: 0 }, skipped: [{ reason: 'locked' }] },
  ],
};

describe('defaultTicks (CR76)', () => {
  const t = defaultTicks(ROWS);
  it('ticks tracked, live rows', () => {
    for (const id of [P1, P3, W1, PR]) expect(t.has(id), id).toBe(true);
  });
  it('leaves deleted and archived rows unticked', () => {
    expect(t.has(P2)).toBe(false);
    expect(t.has(W2)).toBe(false);
  });
  it('leaves disk-only rows unticked, even when main marked one checked', () => {
    expect(t.has(W3)).toBe(false);
    expect(t.has(W4)).toBe(false);
  });
  it("leaves a workspace unticked when its project starts unticked", () => {
    expect(t.has(W5)).toBe(false);
  });
});

describe('toggle', () => {
  it('ticking a workspace ticks its project, as main saves it with one', () => {
    const t = toggle(new Set(), ROWS, W3, true);
    expect([...t].sort()).toEqual([P1, W3].sort());
  });
  it('unticking a project unticks its workspaces', () => {
    const t = toggle(new Set([P1, W1, W3, P3]), ROWS, P1, false);
    expect([...t].sort()).toEqual([P3].sort());
  });
  it('unticking a workspace leaves its project', () => {
    expect([...toggle(new Set([P1, W1]), ROWS, W1, false)]).toEqual([P1]);
  });
  it('an unknown id changes nothing', () => {
    expect([...toggle(new Set([P1]), ROWS, 'nope', true)]).toEqual([P1]);
  });
  it('does not change the set it was given', () => {
    const before = new Set([P1]);
    toggle(before, ROWS, P3, true);
    expect([...before]).toEqual([P1]);
  });
});

describe('commitIds', () => {
  it('is exactly the ticked rows, in preview order', () => {
    expect(commitIds(ROWS, new Set([PR, W1, P1, 'not-a-row']))).toEqual([P1, W1, PR]);
    expect(commitIds(ROWS, new Set())).toEqual([]);
  });
});

describe('groupBySource', () => {
  const g = groupBySource(PREVIEW, ROWS);
  it("keeps K10's source order, including a source with counts and no rows", () => {
    expect(g.map((x) => x.source)).toEqual(['paradev-v2', 'paradev-v1', 'orca', 'disk']);
  });
  it('labels sources in plain text (CR45)', () => {
    expect(g.map((x) => x.label)).toEqual(['Paradev', 'Paradev', 'Orca', 'Git worktrees on disk']);
    expect(sourceLabel('detector')).toBe('Other worktree tools');
    expect(g[1]!.note).toBe('From an earlier version');
  });
  it('splits each source into projects, workspaces and presets', () => {
    const v2 = g[0]!;
    expect(v2.projects.map((r) => r.id)).toEqual([P1, P2]);
    expect(v2.workspaces.map((w) => w.row.id)).toEqual([W1, W2, W5]);
    expect(v2.presets.map((r) => r.id)).toEqual([PR]);
    expect(v2.found).toEqual({ projects: 2, workspaces: 3, presets: 2 });
    expect(v2.skipped).toBe(3);
  });
  it("names a workspace's project, even one another source found", () => {
    const disk = g.find((x) => x.source === 'disk')!;
    expect(disk.workspaces.map((w) => w.projectLabel)).toEqual(['Launch site', 'Docs']);
  });
});

describe('skippedByReason', () => {
  it('groups by reason with counts per source', () => {
    const s = skippedByReason(PREVIEW);
    expect(s.map((x) => [x.reason, x.count])).toEqual([
      ['deleted', 1],
      ['archived', 2],
      ['detached', 1],
      ['bypass_flag', 1],
      ['locked', 1],
    ]);
    expect(s.find((x) => x.reason === 'archived')!.bySource).toEqual([
      { source: 'paradev-v2', label: 'Paradev', count: 1 },
      { source: 'orca', label: 'Orca', count: 1 },
    ]);
  });
});

describe('previewState', () => {
  it('rows when there is something to tick', () => expect(previewState(PREVIEW, ROWS)).toBe('rows'));
  it('nothing when no source found anything', () => expect(previewState({ sources: [] }, [])).toBe('nothing'));
  it('nothing when only ordinary skips remain', () => expect(previewState({ sources: [{ source: 'disk', found: { projects: 0, workspaces: 1, presets: 0 }, skipped: [{ reason: 'detached' }] }] }, [])).toBe('nothing'));
  it('refused when every skip is the guard refusing', () =>
    expect(previewState({ sources: [{ source: 'paradev-v2', found: { projects: 0, workspaces: 0, presets: 0 }, skipped: [{ reason: 'never_read' }, { reason: 'unreadable' }] }] }, [])).toBe('refused'));
});

describe('the rest', () => {
  it('lists projects with repo-config scripts', () => expect(projectsWithScripts(ROWS).map((r) => r.id)).toEqual([P1]));
  it('counts in words', () => {
    expect(countLine({ projects: 1, workspaces: 3, presets: 0 })).toBe('1 project, 3 workspaces');
    expect(countLine({ presets: 2 })).toBe('2 agent presets');
    expect(countLine({})).toBe('nothing');
  });
  it("shows main's sentence without Electron's prefix", () => {
    expect(mainMessage(new Error("Error invoking remote method 'fos:import:preview': Error: Importing needs FounderOS's import read guard, which isn't in this build yet."), 'x')).toBe(
      "Importing needs FounderOS's import read guard, which isn't in this build yet.",
    );
    expect(mainMessage(new Error(''), 'fallback')).toBe('fallback');
  });
});
