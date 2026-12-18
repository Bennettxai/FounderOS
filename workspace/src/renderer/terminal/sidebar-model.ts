/**
 * What TERMINAL's sidebar and toolbar draw, worked out from the list of
 * workspaces: the sections and their rows, which folders are worth a diff
 * stat, the icon and thumbnail letter, the folder short enough to read, and
 * the sentences that say how the list is doing. Pure, so the components that
 * use it (WorkspaceSidebar.tsx, WorkspaceToolbar.tsx) only draw.
 */
import type { GitSummaryResult } from '../../shared/workspace-data';
import { tildify } from '../format';
import { isTerminalPane, type PaneData } from './pane-data';
import type { WorkspaceListState } from './workspace-list';
import { filterWorkspaces, groupByProject, THIS_MAC_ID, type Workspace } from './workspaces';

export type SidebarSection = {
  /** The project's key: what the folded state is remembered by. */
  id: string;
  name: string;
  /** The This Mac group of built-ins. */
  builtin: boolean;
  /** Its workspaces: all of them, or those the search kept. */
  count: number;
  collapsed: boolean;
  /** Folded shut with the workspace on show inside: its header is highlighted in the row's place. */
  holdsActive: boolean;
  /** The rows drawn. None while folded shut. */
  rows: Workspace[];
};

/**
 * The sections of the sidebar, in the list's own order. A search keeps the
 * matching rows and drops the sections left empty; while one is typed nothing
 * stays folded, so a match is never hidden.
 */
export function sidebarSections(input: {
  workspaces: Workspace[];
  query: string;
  /** Ids of the sections folded shut. */
  collapsed: readonly string[];
  activeId: string | null;
}): SidebarSection[] {
  const searching = input.query.trim() !== '';
  const folded = new Set(searching ? [] : input.collapsed);
  return groupByProject(filterWorkspaces(input.workspaces, input.query)).map((group) => {
    const collapsed = folded.has(group.id);
    return {
      id: group.id,
      name: group.projectName,
      builtin: group.id === THIS_MAC_ID,
      count: group.workspaces.length,
      collapsed,
      holdsActive: collapsed && group.workspaces.some((w) => w.id === input.activeId),
      rows: collapsed ? [] : group.workspaces,
    };
  });
}

/**
 * The folders whose diff stat is worth asking git for: the rows on show whose
 * folder is there, each folder once. Home is left out: a home folder is not a
 * checkout with changes to count.
 */
export function statRoots(sections: readonly SidebarSection[]): string[] {
  const roots = new Set<string>();
  for (const section of sections) {
    for (const w of section.rows) {
      if (w.exists === false || w.cwd === 'home') continue;
      roots.add(w.path);
    }
  }
  return [...roots];
}

export type WorkspaceIconKind = 'home' | 'main' | 'branch' | 'other';

/** The mark in front of a row: Home, a project's main checkout, a worktree, or anything else. */
export function workspaceIcon(workspace: Pick<Workspace, 'cwd' | 'type'>): WorkspaceIconKind {
  if (workspace.cwd === 'home') return 'home';
  if (workspace.cwd === 'repo' || workspace.type === 'local') return 'main';
  if (workspace.type === 'worktree') return 'branch';
  return 'other';
}

/** The letter in a project's thumbnail: its first character (an emoji whole), upper case. */
export function projectInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  let first: string | undefined;
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    first = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(trimmed)[Symbol.iterator]().next().value?.segment;
  }
  return (first ?? Array.from(trimmed)[0] ?? '?').toUpperCase();
}

/**
 * A folder for the toolbar: home as `~`, and a path longer than `max`
 * characters with its middle left out (`~/…/owner/name`). Where it starts and
 * its last folder always stay; the last folder is never cut.
 */
export function shortPath(path: string, home: string, max = 56): string {
  const full = tildify(path, home);
  if (full.length <= max) return full;
  const [head = '', ...rest] = full.split('/');
  const parts = rest.filter(Boolean);
  if (parts.length <= 1) return full;
  const tail = [parts.pop()!];
  const short = () => `${head}/…/${tail.join('/')}`;
  while (parts.length > 0) {
    const next = parts[parts.length - 1]!;
    if (short().length + next.length + 1 > max) break;
    tail.unshift(parts.pop()!);
  }
  return short();
}

/**
 * The branch the toolbar names: the list's own word for it, else what
 * `git.summary` says of the folder (a detached HEAD by its short commit).
 * Null when there is nothing to name.
 */
export function toolbarBranch(workspace: Pick<Workspace, 'branch'>, summary: GitSummaryResult | null): string | null {
  const listed = workspace.branch?.trim();
  if (listed) return listed;
  if (!summary || !summary.ok || !summary.isRepo) return null;
  if (summary.branch) return summary.branch;
  return summary.detached && summary.head ? `detached at ${summary.head.slice(0, 7)}` : null;
}

type PaneOfTab = { id: string; kind: string; data: PaneData };

/** How many terminals a workspace has running in this app: its terminal panes whose process has not ended. */
export function liveTerminals(tabs: ReadonlyArray<{ panes: Record<string, PaneOfTab> }>, ended: (paneId: string) => boolean): number {
  let count = 0;
  for (const tab of tabs) {
    for (const pane of Object.values(tab.panes)) if (isTerminalPane(pane) && !ended(pane.id)) count += 1;
  }
  return count;
}

/** Whether a workspace has anything open in this app: a pane in any of its tabs. No tabs at all (never opened) is no. */
export function hasOpenPanes(tabs: ReadonlyArray<{ panes: Record<string, unknown> }> | undefined): boolean {
  return !!tabs && tabs.some((tab) => Object.keys(tab.panes).length > 0);
}

/** What hovering a row says: the whole name, the branch, the folder, and what is wrong with it if anything. */
export function rowTitle(workspace: Workspace, home: string): string {
  const lines = [workspace.name];
  if (workspace.branch) lines.push(workspace.branch);
  lines.push(tildify(workspace.path, home));
  if (workspace.exists === false) lines.push('This folder is missing.');
  if (workspace.unlisted) lines.push('No longer listed. It stays here while its terminals are open.');
  return lines.join('\n');
}

export type ListNotice = { tone: 'info' | 'warn' | 'error'; text: string };

/** A reason as a sentence: main's reasons mostly are already. */
function sentence(reason: string | null): string {
  const text = reason?.trim();
  if (!text) return 'no reason given.';
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/**
 * What the sidebar says about its list, most pressing first: still loading,
 * a read that failed, the git fallback standing in for Paradev and why, or
 * nobody answering at all. Nothing when Paradev answered with workspaces.
 * `listed` is how many workspaces the list has besides the built-ins.
 */
export function listNotices(
  state: Pick<WorkspaceListState, 'status' | 'source' | 'paradevError' | 'worktreeError' | 'error'>,
  listed: number,
): ListNotice[] {
  if (state.status === 'loading') return [{ tone: 'info', text: 'Loading workspaces…' }];
  if (state.status === 'failed') {
    return [{ tone: 'error', text: `The workspace list could not be read: ${sentence(state.error)} Home and the repo still work.` }];
  }
  const notices: ListNotice[] = [];
  if (state.error !== null) {
    notices.push({ tone: 'error', text: `The last refresh failed: ${sentence(state.error)} This is the list from before.` });
  }
  if (state.source === 'git-worktree') {
    notices.push({
      tone: 'warn',
      text: `Paradev did not answer: ${sentence(state.paradevError)} Showing the FounderOS repo's git worktrees instead.`,
    });
  } else if (state.source === 'none') {
    notices.push({
      tone: 'warn',
      text: `No workspaces could be listed. Paradev: ${sentence(state.paradevError)} Git worktrees: ${sentence(state.worktreeError)}`,
    });
  } else if (state.source === 'paradev' && listed === 0) {
    notices.push({ tone: 'info', text: 'Paradev lists no workspaces on this Mac.' });
  }
  return notices;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The line at the foot of the sidebar: how much is listed, and who listed it. Empty before any list has arrived. */
export function listSummary(state: Pick<WorkspaceListState, 'status' | 'source'>, counts: { workspaces: number; projects: number }): string {
  if (state.status !== 'ready' || state.source === null) return '';
  if (state.source === 'none') return 'Built-ins only';
  const who = state.source === 'paradev' ? 'Paradev' : 'git worktrees';
  if (counts.workspaces === 0) return `No workspaces · ${who}`;
  return `${plural(counts.workspaces, 'workspace')} in ${plural(counts.projects, 'project')} · ${who}`;
}
