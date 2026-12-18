/**
 * What the Changes tab draws, worked out from main's two answers
 * (`git.summary`, `git.changes`): the branch line, the totals, the list, and
 * every state that is not a list (not a repository, an error, nothing yet).
 * Pure, so the wording of each state is pinned by tests.
 */
import type { ChangedFile, ChangeStatus, GitChangesResult, GitScope, GitSummaryResult } from '../../../shared/workspace-data';

export type BranchLine = {
  /** The branch, or the short commit when HEAD is detached. */
  branch: string;
  /** The base it is compared with ("origin/main"); null when there is none. */
  from: string | null;
  detached: boolean;
};

export type ChangesView =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'not-repo'; reason: string }
  | {
      kind: 'ready';
      branch: BranchLine | null;
      /** The scope the list was made with. */
      scope: GitScope;
      /** A sentence when the list is not compared with what the scope's name suggests. */
      note: string | null;
      files: ChangedFile[];
      totals: { files: number; additions: number; deletions: number };
      /** Set when the list is cut: how many rows there are of how many changed files. */
      truncated: { shown: number; total: number } | null;
      /** Files whose lines are not in the totals (binary, or too big to count). */
      uncounted: number;
    };

const SHORT_COMMIT = 7;

export function branchLine(summary: GitSummaryResult | null): BranchLine | null {
  if (!summary || !summary.ok || !summary.isRepo) return null;
  const branch = summary.branch ?? (summary.head ? summary.head.slice(0, SHORT_COMMIT) : null);
  if (!branch) return null;
  return { branch, from: summary.baseBranch, detached: summary.detached };
}

type ChangesList = Extract<GitChangesResult, { isRepo: true }>;

export function scopeNote(changes: GitChangesResult): string | null {
  if (!changes.ok || !changes.isRepo) return null;
  if (changes.comparedWith === null) return 'No commits yet: every file is new.';
  if (changes.scope === 'all' && changes.baseBranch === null) {
    return 'No base branch found: showing uncommitted changes, compared with the last commit.';
  }
  return null;
}

export function changesView(state: { summary: GitSummaryResult | null; changes: GitChangesResult | null; error: string | null }): ChangesView {
  const { summary, changes, error } = state;
  if (changes && changes.ok && changes.isRepo) return ready(summary, changes);
  if (changes && changes.ok && !changes.isRepo) return { kind: 'not-repo', reason: changes.reason };
  if (changes && !changes.ok) return { kind: 'error', message: changes.error };
  if (error) return { kind: 'error', message: error };
  if (summary && !summary.ok) return { kind: 'error', message: summary.error };
  if (summary && summary.ok && !summary.isRepo) return { kind: 'not-repo', reason: summary.reason };
  return { kind: 'loading' };
}

function ready(summary: GitSummaryResult | null, changes: ChangesList): ChangesView {
  return {
    kind: 'ready',
    branch: branchLine(summary),
    scope: changes.scope,
    note: scopeNote(changes),
    files: changes.files,
    totals: { files: changes.totals.files, additions: changes.totals.additions, deletions: changes.totals.deletions },
    truncated: changes.truncated ? { shown: changes.files.length, total: changes.totals.files } : null,
    uncounted: changes.totals.uncounted,
  };
}

export function filesLabel(count: number): string {
  return `${count} ${count === 1 ? 'file' : 'files'}`;
}

/** Everything the list knows about a file's state. Two different states of a file give two different strings. */
export function fileFingerprint(file: ChangedFile): string {
  return [file.status, file.additions, file.deletions, file.binary ? 'b' : 't', file.counted ? 'c' : 'u', file.oldPath ?? ''].join('|');
}

/**
 * The fingerprint of `path` in a list made with `scope`: "gone" when the file
 * left the list, null when the list cannot say (no list, another scope, or a
 * cut list that does not hold the file).
 */
export function fingerprintFor(changes: GitChangesResult | null, path: string, scope: GitScope): string | null {
  if (!changes || !changes.ok || !changes.isRepo || changes.scope !== scope) return null;
  const file = changes.files.find((f) => f.path === path);
  if (file) return fileFingerprint(file);
  return changes.truncated ? null : 'gone';
}

/** The changed files with their status, for colouring the file tree. */
export function statusEntries(files: readonly ChangedFile[]): Array<{ path: string; status: ChangeStatus }> {
  return files.map((f) => ({ path: f.path, status: f.status }));
}
