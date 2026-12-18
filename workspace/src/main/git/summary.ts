/**
 * What a workspace folder is to git: not a repository (Home is not, and that
 * is a state, not an error), or a repository with its branch, its commit, and
 * the base it is compared with: the remote's default branch, and the
 * merge-base where this branch left it.
 */
import { promises as fs } from 'node:fs';
import type { GitSummaryResult } from '../../shared/workspace-data';
import { pickBaseRef, shortRemoteRef } from './parse';
import { gitComplaint, gitFailure, type Git } from './run';

/** The tree with nothing in it, which git knows without it being stored. */
const EMPTY_TREE = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
} as const;

export type Repo = {
  kind: 'repo';
  branch: string | null;
  detached: boolean;
  /** Null when there are no commits yet. */
  head: string | null;
  /** "origin/main", or null when no remote names a default branch this branch shares history with. */
  baseBranch: string | null;
  mergeBase: string | null;
  emptyTree: string;
};

export type RepoState = Repo | { kind: 'not-repo'; reason: string } | { kind: 'error'; error: string };

const line = (buf: Buffer) => buf.toString('utf8').replace(/\r?\n$/, '');

export async function readRepo(git: Git, realRoot: string): Promise<RepoState> {
  const top = await git(['rev-parse', '--show-toplevel']);
  const failed = gitFailure(top, 'rev-parse');
  if (failed) return { kind: 'error', error: `${failed}.` };
  if (top.code !== 0) {
    if (/not a git repository/i.test(top.stderr)) return { kind: 'not-repo', reason: 'This folder is not a git repository.' };
    if (/must be run in a work tree/i.test(top.stderr)) {
      return { kind: 'not-repo', reason: 'This folder is inside a git directory, not a working tree.' };
    }
    return { kind: 'error', error: `git: ${gitComplaint(top)}.` };
  }
  const toplevel = line(top.stdout);
  let realTop = toplevel;
  try {
    realTop = await fs.realpath(toplevel);
  } catch {
    // compare as printed
  }
  if (realTop !== realRoot) {
    return { kind: 'not-repo', reason: `This folder is inside the repository at ${toplevel}, not its top level.` };
  }

  const [branch, head, remotes, format] = await Promise.all([
    git(['symbolic-ref', '--quiet', '--short', 'HEAD']),
    git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    git(['for-each-ref', '--format=%(refname)%09%(symref)', 'refs/remotes']),
    git(['rev-parse', '--show-object-format']),
  ]);
  for (const [r, what] of [
    [branch, 'symbolic-ref'],
    [head, 'rev-parse'],
    [remotes, 'for-each-ref'],
  ] as const) {
    const why = gitFailure(r, what);
    if (why) return { kind: 'error', error: `${why}.` };
  }

  const branchName = branch.code === 0 ? line(branch.stdout) || null : null;
  const headSha = head.code === 0 ? line(head.stdout) || null : null;
  const baseRef = remotes.code === 0 ? pickBaseRef(remotes.stdout.toString('utf8')) : null;

  let mergeBase: string | null = null;
  if (headSha && baseRef) {
    const mb = await git(['merge-base', 'HEAD', baseRef]);
    const why = gitFailure(mb, 'merge-base');
    if (why) return { kind: 'error', error: `${why}.` };
    // Exit 1 is git saying the two share no history: then there is nothing to compare with.
    if (mb.code === 0) mergeBase = line(mb.stdout) || null;
  }

  return {
    kind: 'repo',
    branch: branchName,
    detached: branchName === null && headSha !== null,
    head: headSha,
    baseBranch: mergeBase && baseRef ? shortRemoteRef(baseRef) : null,
    mergeBase,
    emptyTree: format.code === 0 && line(format.stdout) === 'sha256' ? EMPTY_TREE.sha256 : EMPTY_TREE.sha1,
  };
}

/**
 * What a scope is compared with. "all" is the merge-base with the base branch
 * when there is one; otherwise, and for "uncommitted", it is HEAD. A
 * repository with no commits compares with the empty tree.
 */
export function comparedWith(repo: Repo, scope: 'all' | 'uncommitted'): { commit: string | null; treeish: string } {
  const commit = (scope === 'all' ? repo.mergeBase : null) ?? repo.head;
  return { commit, treeish: commit ?? repo.emptyTree };
}

export async function gitSummary(git: Git, realRoot: string): Promise<GitSummaryResult> {
  const repo = await readRepo(git, realRoot);
  if (repo.kind === 'error') return { ok: false, error: repo.error };
  if (repo.kind === 'not-repo') return { ok: true, isRepo: false, reason: repo.reason };
  return {
    ok: true,
    isRepo: true,
    branch: repo.branch,
    detached: repo.detached,
    head: repo.head,
    baseBranch: repo.baseBranch,
    mergeBase: repo.mergeBase,
  };
}
