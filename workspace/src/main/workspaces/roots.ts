/**
 * The two rules every folder and file request goes through.
 *
 * 1. Known roots. Main keeps the set of workspace folders it has handed out
 *    (Home, the repo, and every workspace it listed). A request names its
 *    root with the exact path it was given; any other string is refused,
 *    whatever it would resolve to.
 * 2. Containment. A path inside a root is relative, has no `..`, and must
 *    really be inside: it is resolved with realpath, links included, and
 *    refused when it lands anywhere else. A link out of the root is never
 *    followed. A path that is not there (a deleted file, for its diff) is
 *    allowed only when everything above it that is there is inside.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const MAX_PATH_LENGTH = 4096;

export class KnownRoots {
  private readonly paths = new Set<string>();

  /** Register a folder main is about to hand out. Stored normalized; a relative path is ignored. */
  add(rootPath: string): void {
    if (typeof rootPath !== 'string' || !path.isAbsolute(rootPath)) return;
    this.paths.add(path.resolve(rootPath));
  }

  /** True only for the exact string that was handed out. */
  has(root: string): boolean {
    return this.paths.has(root);
  }

  list(): string[] {
    return [...this.paths];
  }
}

export type ResolvedRoot = { ok: true; root: string; realRoot: string } | { ok: false; error: string };

const NOT_LISTED = 'That folder is not one of the listed workspaces.';

/** The root a request named: one main handed out, and a folder that is there. */
export async function resolveRoot(roots: KnownRoots, root: unknown): Promise<ResolvedRoot> {
  if (typeof root !== 'string' || !roots.has(root)) return { ok: false, error: NOT_LISTED };
  try {
    const realRoot = await fs.realpath(root);
    if (!(await fs.stat(realRoot)).isDirectory()) return { ok: false, error: 'That workspace is not a folder.' };
    return { ok: true, root, realRoot };
  } catch {
    return { ok: false, error: 'That workspace folder is not there any more.' };
  }
}

export type Inside =
  | {
      ok: true;
      /** The path as asked, tidied: forward slashes, no empty or `.` parts. "" is the root. */
      rel: string;
      /** Where it really is (links resolved); for a path that is not there, where it would be. */
      abs: string;
      exists: boolean;
    }
  | { ok: false; error: string };

const NOT_A_PATH: Inside = { ok: false, error: 'That is not a path.' };
const NOT_RELATIVE: Inside = { ok: false, error: 'Paths are relative to the workspace folder.' };
const OUTSIDE: Inside = { ok: false, error: 'That path leads outside the workspace.' };
const UNRESOLVABLE: Inside = { ok: false, error: 'That path cannot be resolved (a link that leads nowhere).' };

const isMissing = (err: unknown) => {
  const code = (err as { code?: string } | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** True when `real` is the root or below it. Both must be real paths. */
export function isWithin(realRoot: string, real: string): boolean {
  if (real === realRoot) return true;
  const prefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  return real.startsWith(prefix);
}

async function follow(realRoot: string, abs: string): Promise<{ ok: true; abs: string; exists: boolean } | { ok: false; error: string }> {
  try {
    const real = await fs.realpath(abs);
    return isWithin(realRoot, real) ? { ok: true, abs: real, exists: true } : OUTSIDE;
  } catch (err) {
    if (!isMissing(err)) return UNRESOLVABLE;
  }
  // Not there. Whatever above it is there must still be inside.
  let p = abs;
  for (;;) {
    let there = true;
    try {
      await fs.lstat(p);
    } catch (err) {
      if (!isMissing(err)) return UNRESOLVABLE;
      there = false;
    }
    if (there) {
      try {
        return isWithin(realRoot, await fs.realpath(p)) ? { ok: true, abs, exists: false } : OUTSIDE;
      } catch {
        return UNRESOLVABLE; // a link that leads nowhere
      }
    }
    const parent = path.dirname(p);
    if (parent === p || !isWithin(realRoot, parent)) return OUTSIDE;
    p = parent;
  }
}

/**
 * Resolve `rel` inside a root (given as its real path).
 *
 * - 'follow': every link on the way, the last name included, is resolved and
 *   must land inside the root. For reading a file or listing a folder.
 * - 'leaf': the folders above are resolved the same way, but the last name is
 *   returned as it is, not followed. For git, which treats a link as a link;
 *   the caller must then use lstat/readlink, never read through it.
 */
export async function resolveInside(realRoot: string, rel: unknown, mode: 'follow' | 'leaf'): Promise<Inside> {
  if (typeof rel !== 'string' || rel.length > MAX_PATH_LENGTH || rel.includes('\0')) return NOT_A_PATH;
  if (path.isAbsolute(rel)) return NOT_RELATIVE;
  const parts = rel.split('/').filter((s) => s !== '' && s !== '.');
  if (parts.includes('..')) return OUTSIDE;
  const tidy = parts.join('/');
  if (parts.length === 0) return { ok: true, rel: '', abs: realRoot, exists: true };

  if (mode === 'follow') {
    const r = await follow(realRoot, path.join(realRoot, ...parts));
    return r.ok ? { ok: true, rel: tidy, abs: r.abs, exists: r.exists } : r;
  }

  const parent = await follow(realRoot, path.join(realRoot, ...parts.slice(0, -1)));
  if (!parent.ok) return parent;
  const abs = path.join(parent.abs, parts.at(-1)!);
  if (!parent.exists) return { ok: true, rel: tidy, abs, exists: false };
  try {
    await fs.lstat(abs);
    return { ok: true, rel: tidy, abs, exists: true };
  } catch (err) {
    return isMissing(err) ? { ok: true, rel: tidy, abs, exists: false } : UNRESOLVABLE;
  }
}
