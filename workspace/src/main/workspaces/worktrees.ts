/**
 * The fallback list of workspaces: the worktrees of the configured repo, from
 * `git worktree list --porcelain`. Used when the Paradev CLI is missing or
 * does not answer. Pure: the caller runs git.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ParadevRow } from './paradev';

export const WORKTREE_LIST_ARGS = ['worktree', 'list', '--porcelain', '-z'] as const;

export type Worktree = { path: string; head: string | null; branch: string | null; bare: boolean; prunable: boolean };

const HEADS = 'refs/heads/';

/** Reads both forms: `-z` (NUL-separated, what main asks for) and the plain one. */
export function parseWorktreeList(text: string): Worktree[] {
  const z = text.includes('\0');
  const records = text.split(z ? '\0\0' : '\n\n');
  const out: Worktree[] = [];
  for (const record of records) {
    let entry: Worktree | null = null;
    for (const line of record.split(z ? '\0' : '\n')) {
      if (!line) continue;
      const space = line.indexOf(' ');
      const key = space < 0 ? line : line.slice(0, space);
      const value = space < 0 ? '' : line.slice(space + 1);
      if (key === 'worktree') {
        entry = { path: value, head: null, branch: null, bare: false, prunable: false };
      } else if (!entry) {
        continue;
      } else if (key === 'HEAD') {
        entry.head = value || null;
      } else if (key === 'branch') {
        entry.branch = value.startsWith(HEADS) ? value.slice(HEADS.length) : value || null;
      } else if (key === 'bare') {
        entry.bare = true;
      } else if (key === 'prunable') {
        entry.prunable = true;
      }
    }
    if (entry?.path) out.push(entry);
  }
  return out;
}

/** The id main mints for a worktree: the same for the same folder, and never mistaken for a Paradev id. */
export function worktreeId(worktreePath: string): string {
  return `worktree-${createHash('sha1').update(worktreePath).digest('hex').slice(0, 16)}`;
}

/**
 * The worktrees as one project named after the repo folder, in git's order
 * (the main checkout first). Bare entries have no folder to work in.
 */
export function worktreeRows(worktrees: readonly Worktree[], repoPath: string): Omit<ParadevRow, 'sortAt'>[] {
  const repo = path.resolve(repoPath);
  const projectName = path.basename(repo);
  return worktrees
    .filter((w) => !w.bare && path.isAbsolute(w.path))
    .map((w, i) => {
      const where = path.resolve(w.path);
      return {
        id: worktreeId(where),
        name: w.branch ?? path.basename(where),
        branch: w.branch,
        projectId: null,
        projectName,
        type: i === 0 ? 'local' : 'worktree',
        path: where,
        lastActivityAt: null,
      };
    });
}
