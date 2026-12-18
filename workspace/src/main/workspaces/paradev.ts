/**
 * Your workspaces, as the Paradev CLI lists them. The read-only
 * `ws list --local --json` command is parsed leniently: unknown keys, nulls
 * and fields of another type never break a row. Archived rows and rows
 * without a folder on this machine are dropped (and counted).
 * Pure: the caller runs the command.
 */
import path from 'node:path';
import { z } from 'zod';
import { WORKSPACE_ID_RE } from '../../shared/ids';
import type { Workspace, WorkspaceProject } from '../../shared/workspace-data';
import { expandHome } from '../paths';
import { candidateDirs, findBinary } from '../shell-path';

export const PARADEV_LIST_ARGS = ['ws', 'list', '--local', '--json'] as const;

/** The CLI's name, then the name it had before the rename. */
export const PARADEV_BINARIES = ['paradev', 'superset'] as const;

/** The login shell's PATH and the usual places, then where Paradev puts its own shims. */
export function paradevDirs(pathValue: string | null | undefined, home: string): string[] {
  return [...new Set([...candidateDirs(pathValue, home), path.join(home, '.paradev', 'bin'), path.join(home, '.superset', 'bin')])];
}

export function findParadev(dirs: string[], isExecutable: (p: string) => boolean): string | null {
  for (const name of PARADEV_BINARIES) {
    const found = findBinary(name, dirs, isExecutable);
    if (found) return found;
  }
  return null;
}

/** The deep link that opens one workspace in Paradev. Main builds it; the page never sends a URL. */
export function paradevUrl(id: string): string {
  if (!WORKSPACE_ID_RE.test(id)) throw new Error('not a workspace id');
  return `paradev://v2-workspace/${id}`;
}

const text = z.string().nullish().catch(null);
const when = z.union([z.number(), z.string()]).nullish().catch(null);

const RowSchema = z.looseObject({
  id: z.string().regex(WORKSPACE_ID_RE),
  name: text,
  branch: text,
  projectId: text,
  projectName: text,
  type: text,
  worktreePath: text,
  lastActivityAt: when,
  updatedAt: when,
  createdAt: when,
  archivedAt: z.unknown().optional(),
});

export type ParadevRow = {
  id: string;
  name: string;
  branch: string | null;
  projectId: string | null;
  projectName: string;
  type: string;
  /** Absolute, normalized. */
  path: string;
  /** Epoch ms, or null when the CLI does not know. */
  lastActivityAt: number | null;
  /** What to sort by: activity, else last update, else creation, else 0. */
  sortAt: number;
};

export type ParadevParse =
  | { ok: true; rows: ParadevRow[]; archivedIds?: Set<string>; total: number; dropped: { archived: number; noPath: number; invalid: number } }
  | { ok: false; error: string };

const NO_PROJECT = 'No project';

/** Epoch milliseconds from a number (seconds or ms) or a date string. */
function epochMs(v: number | string | null | undefined): number | null {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v <= 0) return null;
    return v < 1e11 ? Math.round(v * 1000) : Math.round(v);
  }
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

const clean = (v: string | null | undefined): string | null => {
  const s = v?.trim();
  return s ? s : null;
};

/** The JSON in what the CLI printed, even behind a notice line. */
export function readJson(stdout: string): unknown {
  const trimmed = stdout.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // maybe a notice came first
  }
  const start = trimmed.search(/\n[\[{]/);
  if (start >= 0) {
    try {
      return JSON.parse(trimmed.slice(start + 1));
    } catch {
      // not JSON after all
    }
  }
  return undefined;
}

function listIn(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    for (const key of ['workspaces', 'data', 'items']) {
      const inner = (value as Record<string, unknown>)[key];
      if (Array.isArray(inner)) return inner;
    }
  }
  return null;
}

export function parseParadevList(stdout: string, home: string, hostId?: string): ParadevParse {
  if (!stdout.trim()) return { ok: false, error: 'it printed nothing' };
  const json = readJson(stdout);
  if (json === undefined) return { ok: false, error: 'what it printed is not JSON' };
  const list = listIn(json);
  if (!list) return { ok: false, error: 'what it printed is not a list of workspaces' };

  const rows: ParadevRow[] = [];
  const archivedIds = new Set<string>();
  const dropped = { archived: 0, noPath: 0, invalid: 0 };
  for (const item of list) {
    const parsed = RowSchema.safeParse(item);
    if (!parsed.success) {
      dropped.invalid += 1;
      continue;
    }
    const row = parsed.data;
    if (hostId !== undefined && row.hostId !== hostId) {
      return { ok: false, error: 'the workspace list did not match the requested device' };
    }
    if (row.archivedAt !== null && row.archivedAt !== undefined && row.archivedAt !== false && row.archivedAt !== '') {
      archivedIds.add(row.id);
      dropped.archived += 1;
      continue;
    }
    const raw = clean(row.worktreePath);
    const expanded = raw && hostId === undefined ? expandHome(raw, home) : raw;
    if (!expanded || !path.isAbsolute(expanded) || (hostId !== undefined && row.worktreeExists !== true)) {
      dropped.noPath += 1;
      continue;
    }
    const where = path.resolve(expanded);
    const branch = clean(row.branch);
    const lastActivityAt = epochMs(row.lastActivityAt);
    rows.push({
      id: row.id,
      name: clean(row.name) ?? branch ?? path.basename(where),
      branch,
      projectId: clean(row.projectId),
      projectName: clean(row.projectName) ?? NO_PROJECT,
      type: clean(row.type) ?? 'unknown',
      path: where,
      lastActivityAt,
      sortAt: lastActivityAt ?? epochMs(row.updatedAt) ?? epochMs(row.createdAt) ?? 0,
    });
  }
  return { ok: true, rows, total: list.length, dropped, ...(hostId && { archivedIds }) };
}

const byName = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });

/**
 * Projects sorted by name, each with its workspaces by most recent activity
 * (a tie keeps the order given). `exists` is what is on disk now.
 */
export function groupProjects(
  rows: readonly (Omit<ParadevRow, 'sortAt'> & { sortAt?: number })[],
  isDir: (p: string) => boolean,
): WorkspaceProject[] {
  const groups = new Map<string, { id: string; name: string; rows: { sortAt: number; workspace: Workspace }[] }>();
  for (const row of rows) {
    const key = row.projectId ?? `name:${row.projectName}`;
    let group = groups.get(key);
    if (!group) {
      group = { id: key, name: row.projectName, rows: [] };
      groups.set(key, group);
    }
    group.rows.push({
      sortAt: row.sortAt ?? row.lastActivityAt ?? 0,
      workspace: {
        id: row.id,
        name: row.name,
        projectId: row.projectId,
        projectName: row.projectName,
        branch: row.branch,
        path: row.path,
        type: row.type,
        exists: isDir(row.path),
        lastActivityAt: row.lastActivityAt,
      },
    });
  }
  return [...groups.values()]
    .sort((a, b) => byName(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((g) => ({
      id: g.id,
      name: g.name,
      // Array.prototype.sort is stable, so equal activity keeps the given order.
      workspaces: g.rows.sort((a, b) => b.sortAt - a.sortAt).map((r) => r.workspace),
    }));
}
