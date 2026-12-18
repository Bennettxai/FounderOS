/**
 * The changed files of a workspace, for one scope:
 *
 * - "all": everything on this branch since it left the base branch (the
 *   working tree against the merge-base), so committed, staged, unstaged and
 *   untracked work all show.
 * - "uncommitted": the working tree and the index against HEAD, untracked
 *   files included.
 *
 * Tracked changes come from one `git diff --raw --numstat -z` (statuses and
 * line counts in a single pass over the working tree, renames detected),
 * untracked files from `git ls-files --others --exclude-standard`. An
 * untracked file's lines are counted as additions by reading it, with the work
 * capped: nothing over 1 MB, and only so many files.
 */
import { promises as fs } from 'node:fs';
import type { ChangedFile, GitChangesResult, GitScope } from '../../shared/workspace-data';
import { readHead } from '../files/read';
import { countLines, looksBinary } from '../files/text';
import { resolveInside } from '../workspaces/roots';
import { mergeChanges, parseLsFilesZ, parseRawNumstatZ, sortByPath } from './parse';
import { GIT_WORKTREE_TIMEOUT_MS, gitComplaint, gitFailure, type Git } from './run';
import { comparedWith, readRepo } from './summary';

/** An untracked file bigger than this is listed without a line count. */
export const UNTRACKED_COUNT_MAX_BYTES = 1024 * 1024;
/** How many untracked files are opened to count their lines. */
export const UNTRACKED_COUNT_MAX_FILES = 400;
/** And how many bytes of them are read in all, for one answer. */
export const UNTRACKED_COUNT_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const COUNT_AT_ONCE = 8;
/** How many changed files one answer holds. */
export const CHANGED_FILES_CAP = 5000;

/** Flags every diff this app asks for carries: renames found, nothing external run. */
export const DIFF_FLAGS = ['-M', '--no-color', '--no-ext-diff', '--no-textconv'] as const;

export type ChangeLimits = { maxFiles?: number; maxCounted?: number };

const uncounted = (path: string, binary = false): ChangedFile => ({
  path,
  status: 'untracked',
  additions: 0,
  deletions: 0,
  binary,
  counted: false,
});

/**
 * One untracked file as a change: its lines are all additions. Never reads
 * through a link. `spend` is told how many bytes are about to be read and
 * answers whether the budget allows it.
 */
async function untrackedFile(realRoot: string, rel: string, spend: (bytes: number) => boolean): Promise<ChangedFile> {
  const where = await resolveInside(realRoot, rel, 'leaf');
  if (!where.ok || !where.exists) return uncounted(rel);
  try {
    const stat = await fs.lstat(where.abs);
    // git stores a link as one line: where it points.
    if (stat.isSymbolicLink()) return { ...uncounted(rel), additions: 1, counted: true };
    if (!stat.isFile() || stat.size > UNTRACKED_COUNT_MAX_BYTES || !spend(stat.size)) return uncounted(rel);
    const head = await readHead(where.abs, UNTRACKED_COUNT_MAX_BYTES);
    if (!head.ok) return uncounted(rel);
    if (looksBinary(head.buf)) return uncounted(rel, true);
    return { ...uncounted(rel), additions: countLines(head.buf), counted: true };
  } catch {
    return uncounted(rel);
  }
}

export async function gitChanges(git: Git, realRoot: string, scope: GitScope, limits: ChangeLimits = {}): Promise<GitChangesResult> {
  const repo = await readRepo(git, realRoot);
  if (repo.kind === 'error') return { ok: false, error: repo.error };
  if (repo.kind === 'not-repo') return { ok: true, isRepo: false, reason: repo.reason };

  const against = comparedWith(repo, scope);
  // These two read the working tree, which can be slow the first time (see GIT_WORKTREE_TIMEOUT_MS).
  const slow = { timeoutMs: GIT_WORKTREE_TIMEOUT_MS };
  const [diff, others] = await Promise.all([
    git(['diff', '--raw', '--numstat', '-z', ...DIFF_FLAGS, against.treeish, '--'], slow),
    git(['ls-files', '--others', '--exclude-standard', '-z'], slow),
  ]);
  for (const [r, what] of [
    [diff, 'diff'],
    [others, 'ls-files'],
  ] as const) {
    const why = gitFailure(r, what);
    if (why) return { ok: false, error: `${why}.` };
    if (r.code !== 0) return { ok: false, error: `git ${what}: ${gitComplaint(r)}.` };
  }

  const { statuses, stats } = parseRawNumstatZ(diff.stdout.toString('utf8'));
  const tracked = mergeChanges(statuses, stats);
  const known = new Set(tracked.map((f) => f.path));
  const maxCounted = limits.maxCounted ?? UNTRACKED_COUNT_MAX_FILES;
  const loose = parseLsFilesZ(others.stdout.toString('utf8'))
    // A trailing slash is a nested repository: a folder, listed as one entry.
    .map((p) => ({ rel: p.endsWith('/') ? p.slice(0, -1) : p, folder: p.endsWith('/') }))
    .filter(({ rel }) => rel !== '' && !known.has(rel));
  const untracked = new Array<ChangedFile>(loose.length);
  let budget = UNTRACKED_COUNT_MAX_TOTAL_BYTES;
  const spend = (bytes: number) => {
    if (bytes > budget) return false;
    budget -= bytes;
    return true;
  };
  let next = 0;
  // A few files at a time, so a folder full of untracked files is never all in memory at once.
  const worker = async () => {
    for (let i = next++; i < loose.length; i = next++) {
      const { rel, folder } = loose[i]!;
      untracked[i] = folder || i >= maxCounted ? uncounted(rel) : await untrackedFile(realRoot, rel, spend);
    }
  };
  await Promise.all(Array.from({ length: COUNT_AT_ONCE }, worker));

  const all = sortByPath([...tracked, ...untracked]);
  const maxFiles = limits.maxFiles ?? CHANGED_FILES_CAP;
  return {
    ok: true,
    isRepo: true,
    scope,
    baseBranch: repo.baseBranch,
    comparedWith: against.commit,
    files: all.length > maxFiles ? all.slice(0, maxFiles) : all,
    totals: {
      files: all.length,
      additions: all.reduce((n, f) => n + f.additions, 0),
      deletions: all.reduce((n, f) => n + f.deletions, 0),
      uncounted: all.filter((f) => !f.counted).length,
    },
    truncated: all.length > maxFiles,
  };
}
