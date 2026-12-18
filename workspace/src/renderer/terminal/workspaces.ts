/**
 * The workspaces TERMINAL can work in: the rows of its left sidebar. Each
 * workspace has its own tabs and panes (workspace-stores.ts), and every
 * terminal opened in it starts in its folder.
 *
 * They come from the main process (`founderos.workspaces.list()`): Home and the
 * FounderOS repo, which are always there, and your Paradev workspaces
 * under their projects. Until that list has answered, the two built-ins are
 * made from the app config (`listWorkspaces`), so TERMINAL opens at once.
 * `useWorkspaces()` is the seam the rest of TERMINAL reads; workspace-list.ts
 * keeps the list fresh behind it.
 *
 * Everything here is pure: what a list becomes, how two lists merge, what a
 * search keeps.
 */
import { workspaceLabel } from '../format';
import type { AppConfig } from '../../shared/channels';
import type { PtyCwd } from '../../shared/ipc-schemas';
import type { Workspace as ListedWorkspace, WorkspacesResult } from '../../shared/workspace-data';

export type Workspace = {
  /** Stable for the life of the app: the key of the workspace's pane store. */
  id: string;
  /** The row in the sidebar. May start with an emoji. */
  name: string;
  /** The group the row sits under. */
  projectName: string;
  /** Where its terminals start (what main's pty:create takes). */
  cwd: PtyCwd;
  /** The folder itself: for display, and the `root` of every git and file call. */
  path: string;
  /** What groups it in the sidebar. Without one, the project name does. */
  projectId?: string;
  /** Null when unknown or detached. */
  branch?: string | null;
  /** "builtin", or Paradev's own word: "local" (a project's main checkout), "worktree", "session". */
  type?: string;
  /** False when its folder is not there. Not set means nobody has looked yet. */
  exists?: boolean;
  /** Who listed it. Not set for the built-ins. Only Paradev's can be opened in Paradev. */
  listedBy?: 'paradev' | 'git-worktree';
  /** The list no longer has it; it is still here because it has terminals open. */
  unlisted?: true;
};

export type ProjectGroup = { id: string; projectName: string; workspaces: Workspace[] };

type ListedResult = Extract<WorkspacesResult, { ok: true }>;

/** The group the built-ins sit in. */
export const THIS_MAC = 'This Mac';
export const THIS_MAC_ID = 'this-mac';

const BUILTIN = 'builtin';

/**
 * Where a workspace's terminals start. The two built-ins keep the fixed
 * choices main has always known; every other workspace names its own folder,
 * with the exact path main handed out (main refuses any other).
 */
export function cwdFor(workspace: Pick<ListedWorkspace, 'id' | 'type' | 'path'>): PtyCwd {
  if (workspace.type === BUILTIN && (workspace.id === 'home' || workspace.id === 'repo')) return workspace.id;
  return { root: workspace.path };
}

/** The built-ins as the app config knows them: what is on show until the list answers. */
export function listWorkspaces(config: Pick<AppConfig, 'home' | 'repoPath'>): Workspace[] {
  const builtin = (id: 'home' | 'repo', name: string, path: string): Workspace => ({
    id,
    name,
    projectId: THIS_MAC_ID,
    projectName: THIS_MAC,
    cwd: id,
    path,
    type: BUILTIN,
  });
  const list = [builtin('home', 'Home', config.home)];
  if (config.repoPath) list.push(builtin('repo', 'FounderOS', config.repoPath));
  return list;
}

/** The list main answered with, as rows: the built-ins, then each project's workspaces in the order given. */
export function workspacesFromList(result: Pick<ListedResult, 'source' | 'builtins' | 'projects'>, hostId?: string): Workspace[] {
  const seen = new Set<string>();
  const rows: Workspace[] = [];
  const add = (row: Workspace) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    rows.push(row);
  };
  for (const w of result.builtins) {
    add({ id: w.id, name: w.name, projectId: THIS_MAC_ID, projectName: THIS_MAC, cwd: cwdFor(w), path: w.path, type: w.type, exists: w.exists });
  }
  const listedBy = result.source === 'paradev' ? 'paradev' : 'git-worktree';
  for (const project of result.projects) {
    for (const w of project.workspaces) {
      add({
        id: w.id,
        name: w.name,
        projectId: project.id,
        projectName: project.name,
        cwd: hostId ? { hostId, workspaceId: w.id } : cwdFor(w),
        path: w.path,
        branch: w.branch,
        type: w.type,
        exists: w.exists,
        listedBy,
      });
    }
  }
  if (hostId) distinguishDuplicates(rows);
  return rows;
}

// Recurring jobs can share a name, including the name of the terminal inside each one.
function distinguishDuplicates(rows: Workspace[]) {
  const groups = new Map<string, Workspace[]>();
  for (const w of rows) {
    const key = JSON.stringify([w.projectId, workspaceLabel(w.name)]);
    const group = groups.get(key) ?? [];
    group.push(w);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const labels = group.map(w => w.branch?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? w.branch?.split('/').at(-1));
    group.forEach((w, i) => {
      const label = labels[i];
      const distinct = label && labels.indexOf(label) === labels.lastIndexOf(label);
      const prefix = w.id.slice(0, 7);
      const id = group.some(other => w !== other && other.id.startsWith(prefix)) ? w.id : prefix;
      w.name = (distinct ? label : id) + ' · ' + workspaceLabel(w.name);
    });
  }
}

/** What a workspace is grouped by. */
export const projectKey = (workspace: Pick<Workspace, 'projectId' | 'projectName'>): string =>
  workspace.projectId ?? `name:${workspace.projectName}`;

/**
 * Whether a workspace can be put on show. One whose folder is missing cannot,
 * unless it still has terminals open here: those have to stay reachable.
 */
export function canOpen(workspace: Workspace, hasTerminals: boolean): boolean {
  return workspace.exists !== false || hasTerminals;
}

/**
 * The workspace with that id, else the first one, else null. With `openable`,
 * only among those that can be opened.
 */
export function pickWorkspace(
  workspaces: readonly Workspace[],
  id: string | null,
  openable: (workspace: Workspace) => boolean = () => true,
): Workspace | null {
  const asked = workspaces.find((w) => w.id === id);
  if (asked && openable(asked)) return asked;
  return workspaces.find(openable) ?? null;
}

/** Workspaces under their project, projects in first-seen order. */
export function groupByProject(workspaces: readonly Workspace[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  for (const workspace of workspaces) {
    const id = projectKey(workspace);
    const group = groups.get(id);
    if (group) group.workspaces.push(workspace);
    else groups.set(id, { id, projectName: workspace.projectName, workspaces: [workspace] });
  }
  return [...groups.values()];
}

/**
 * What the search field keeps: the workspaces where every word of the query
 * is in the workspace's name, its project's name or its branch. A blank query
 * keeps the list as it is.
 */
export function filterWorkspaces(workspaces: Workspace[], query: string): Workspace[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return workspaces;
  return workspaces.filter((w) => {
    const text = `${w.name}\n${w.projectName}\n${w.branch ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

function sameCwd(a: PtyCwd, b: PtyCwd): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  if ('root' in a) return 'root' in b && a.root === b.root;
  return 'hostId' in b && a.hostId === b.hostId && a.workspaceId === b.workspaceId;
}

const sameWorkspace = (a: Workspace, b: Workspace): boolean =>
  a.id === b.id &&
  a.name === b.name &&
  a.projectId === b.projectId &&
  a.projectName === b.projectName &&
  a.path === b.path &&
  a.branch === b.branch &&
  a.type === b.type &&
  a.exists === b.exists &&
  a.listedBy === b.listedBy &&
  a.unlisted === b.unlisted &&
  sameCwd(a.cwd, b.cwd);

/**
 * A fresh list in place of the last one.
 *
 * A workspace the fresh list dropped goes, unless `keep` says it still has
 * terminals open here: then it stays, marked `unlisted`, after the rows of
 * its project (at the end when the project is gone too).
 *
 * Rows that did not change keep their object, and a list where nothing
 * changed is the previous array itself, so a re-read that found nothing new
 * redraws nothing.
 */
export function mergeWorkspaces(previous: Workspace[], fresh: readonly Workspace[], keep: (id: string) => boolean): Workspace[] {
  const next: Workspace[] = [...fresh];
  const listed = new Set(fresh.map((w) => w.id));
  for (const old of previous) {
    if (listed.has(old.id) || !keep(old.id)) continue;
    const kept: Workspace = old.unlisted ? old : { ...old, unlisted: true };
    const key = projectKey(kept);
    let at = -1;
    for (let i = 0; i < next.length; i++) if (projectKey(next[i]!) === key) at = i;
    if (at < 0) next.push(kept);
    else next.splice(at + 1, 0, kept);
  }

  const before = new Map(previous.map((w) => [w.id, w]));
  const merged = next.map((w) => {
    const old = before.get(w.id);
    return old && sameWorkspace(old, w) ? old : w;
  });
  const unchanged = merged.length === previous.length && merged.every((w, i) => w === previous[i]);
  return unchanged ? previous : merged;
}
