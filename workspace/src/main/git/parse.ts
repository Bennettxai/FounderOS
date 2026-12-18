/**
 * Parsers for what git prints. Everything is read from `-z` output, where
 * names are NUL-separated and never quoted, so a name with a space, a tab, a
 * quote or a non-ASCII letter comes through as it is. Pure.
 */
import type { ChangedFile, ChangeStatus } from '../../shared/workspace-data';

export type NameStatus = { status: Exclude<ChangeStatus, 'untracked'>; path: string; oldPath?: string };
export type Numstat = { path: string; oldPath?: string; additions: number; deletions: number; binary: boolean };

const tokens = (text: string): string[] => {
  const parts = text.split('\0');
  if (parts.at(-1) === '') parts.pop();
  return parts;
};

/** git's status letter: A, M, D, T (type change), U (unmerged), R/C with a score. */
function statusOf(letter: string): NameStatus['status'] | null {
  switch (letter[0]) {
    case 'A':
    case 'C':
      return 'added';
    case 'D':
      return 'deleted';
    case 'M':
    case 'T':
    case 'U':
      return 'modified';
    case 'R':
      return 'renamed';
    default:
      return null;
  }
}

/**
 * One status record starting at `t[i]`: its letter (with a score for R and C),
 * then one name, or two for a rename or copy. Returns where the next record
 * starts, or null when the output was cut off mid-record.
 */
function statusRecord(letter: string, t: string[], i: number, out: NameStatus[]): number | null {
  const two = letter[0] === 'R' || letter[0] === 'C';
  const first = t[i++];
  const second = two ? t[i++] : undefined;
  if (first === undefined || (two && second === undefined)) return null;
  const status = statusOf(letter);
  if (status && letter[0] === 'R') out.push({ status, path: second!, oldPath: first });
  else if (status) out.push({ status, path: two ? second! : first });
  return i;
}

/** `git diff --name-status -z`: `M\0path\0`, and `R<score>\0old\0new\0` for a rename. */
export function parseNameStatusZ(text: string): NameStatus[] {
  const t = tokens(text);
  const out: NameStatus[] = [];
  for (let i = 0; i < t.length; ) {
    const next = statusRecord(t[i]!, t, i + 1, out);
    if (next === null) break;
    i = next;
  }
  return out;
}

/** `git diff --numstat -z`: `adds\tdels\tpath\0`, and `adds\tdels\t\0old\0new\0` for a rename. */
export function parseNumstatZ(text: string): Numstat[] {
  return numstatRecords(tokens(text), 0);
}

function numstatRecords(t: string[], from: number): Numstat[] {
  const out: Numstat[] = [];
  for (let i = from; i < t.length; ) {
    const head = t[i++]!;
    const a = head.indexOf('\t');
    const b = a < 0 ? -1 : head.indexOf('\t', a + 1);
    if (b < 0) continue;
    const adds = head.slice(0, a);
    const dels = head.slice(a + 1, b);
    const name = head.slice(b + 1);
    const binary = adds === '-' || dels === '-';
    const counts = { additions: binary ? 0 : Number(adds) || 0, deletions: binary ? 0 : Number(dels) || 0, binary };
    if (name !== '') {
      out.push({ path: name, ...counts });
      continue;
    }
    const oldPath = t[i++];
    const path = t[i++];
    if (oldPath === undefined || path === undefined) break; // cut off
    out.push({ path, oldPath, ...counts });
  }
  return out;
}

/** A `--raw` record's head: `:<mode> <mode> <object> <object> <letter>[score]`. */
const RAW_HEAD = /^:[0-7]{6} [0-7]{6} [0-9a-f]+ [0-9a-f]+ ([A-Z]\d*)$/;

/**
 * `git diff --raw --numstat -z`: every status record, then every numstat
 * record, from one run of git (one pass over the working tree instead of two).
 * Names are read by position, so a name that happens to look like a record
 * head is still a name.
 */
export function parseRawNumstatZ(text: string): { statuses: NameStatus[]; stats: Numstat[] } {
  const t = tokens(text);
  const statuses: NameStatus[] = [];
  let i = 0;
  while (i < t.length) {
    const head = RAW_HEAD.exec(t[i]!);
    if (!head) break; // the numstat records start here
    const next = statusRecord(head[1]!, t, i + 1, statuses);
    if (next === null) return { statuses, stats: [] }; // cut off
    i = next;
  }
  return { statuses, stats: numstatRecords(t, i) };
}

/** `git ls-files -z`: one name per NUL. */
export function parseLsFilesZ(text: string): string[] {
  return tokens(text).filter((p) => p !== '');
}

const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The tracked changes: each file's status with its line counts, sorted by path. */
export function mergeChanges(statuses: readonly NameStatus[], stats: readonly Numstat[]): ChangedFile[] {
  const counts = new Map(stats.map((s) => [s.path, s]));
  const files = new Map<string, ChangedFile>();
  for (const s of statuses) {
    const n = counts.get(s.path);
    files.set(s.path, {
      path: s.path,
      ...(s.oldPath !== undefined ? { oldPath: s.oldPath } : {}),
      status: s.status,
      additions: n?.additions ?? 0,
      deletions: n?.deletions ?? 0,
      binary: n?.binary ?? false,
      counted: n !== undefined && !n.binary,
    });
  }
  return [...files.values()].sort(byPath);
}

export function sortByPath<T extends { path: string }>(files: T[]): T[] {
  return files.sort(byPath);
}

const REMOTES = 'refs/remotes/';

/**
 * The remote default branch, from `git for-each-ref
 * --format=%(refname)%09%(symref) refs/remotes`: origin's HEAD, else
 * origin/main or origin/master, else another remote's HEAD. Null when no
 * remote names one. Returns the full ref.
 */
export function pickBaseRef(forEachRef: string): string | null {
  const refs = new Set<string>();
  const heads = new Map<string, string>();
  for (const line of forEachRef.split('\n')) {
    if (!line) continue;
    const [name, symref] = line.split('\t');
    if (!name?.startsWith(REMOTES)) continue;
    if (name.endsWith('/HEAD')) {
      if (symref) heads.set(name.slice(REMOTES.length, -'/HEAD'.length), symref);
    } else {
      refs.add(name);
    }
  }
  const origin = heads.get('origin');
  if (origin !== undefined) return refs.has(origin) ? origin : null;
  for (const guess of ['main', 'master']) {
    const ref = `${REMOTES}origin/${guess}`;
    if (refs.has(ref)) return ref;
  }
  for (const [, target] of [...heads].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (refs.has(target)) return target;
  }
  return null;
}

/** "refs/remotes/origin/main" as people write it: "origin/main". */
export function shortRemoteRef(ref: string): string {
  return ref.startsWith(REMOTES) ? ref.slice(REMOTES.length) : ref;
}
