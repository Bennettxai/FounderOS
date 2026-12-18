/**
 * List one folder of a workspace, one level at a time: directories first,
 * `.git` left out, each entry with its path from the root. A link says where
 * it leads and is never followed out of the root. When the root is a git
 * repository the entries git ignores are flagged (one `git check-ignore` for
 * the whole folder); when git has no answer the listing still comes back.
 */
import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import type { FileEntry, FilesListResult } from '../../shared/workspace-data';
import type { Git } from '../git/run';
import { isWithin, resolveInside } from '../workspaces/roots';

export const DIR_ENTRY_CAP = 5000;

const byName = (a: string, b: string) =>
  a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);

type Kind = FileEntry['kind'];

function kindOf(d: Dirent): Kind | null {
  if (d.isSymbolicLink()) return 'symlink';
  if (d.isDirectory()) return 'dir';
  if (d.isFile()) return 'file';
  return null; // a FIFO, socket or device: nothing to open
}

async function linkTarget(realRoot: string, abs: string): Promise<NonNullable<FileEntry['linkTo']>> {
  try {
    const real = await fs.realpath(abs);
    if (!isWithin(realRoot, real)) return 'outside';
    return (await fs.stat(real)).isDirectory() ? 'dir' : 'file';
  } catch {
    return 'missing';
  }
}

/** The entries git ignores, or null when git has no answer (not a repository, a submodule, a timeout). */
async function ignoredAmong(git: Git, paths: string[]): Promise<Set<string> | null> {
  if (paths.length === 0) return new Set();
  const r = await git(['check-ignore', '-z', '--stdin'], { input: paths.map((p) => `${p}\0`).join('') });
  // 0: some are ignored, 1: none are. Anything else is git declining to answer.
  if (r.error !== null || r.timedOut || r.overflow || (r.code !== 0 && r.code !== 1)) return null;
  return new Set(r.stdout.toString('utf8').split('\0').filter(Boolean));
}

/**
 * @param realRoot the root's real path
 * @param dir relative to the root; "" is the root itself
 * @param git read-only git in the root, or null to skip the ignore flags
 */
export async function listDirectory(realRoot: string, dir: unknown, git: Git | null, cap = DIR_ENTRY_CAP): Promise<FilesListResult> {
  const where = await resolveInside(realRoot, dir, 'follow');
  if (!where.ok) return where;
  if (!where.exists) return { ok: false, error: 'That folder is not there.' };

  let dirents: Dirent[];
  try {
    dirents = await fs.readdir(where.abs, { withFileTypes: true });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ENOTDIR') return { ok: false, error: 'That is not a folder.' };
    if (code === 'ENOENT') return { ok: false, error: 'That folder is not there.' };
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, error: 'That folder cannot be read (permission denied).' };
    return { ok: false, error: `That folder cannot be read (${code ?? (err as Error).message}).` };
  }

  const kinds = dirents
    .filter((d) => d.name !== '.git')
    .map((d) => ({ name: d.name, kind: kindOf(d) }))
    .filter((d): d is { name: string; kind: Kind } => d.kind !== null)
    .sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || byName(a.name, b.name));
  const truncated = kinds.length > cap;
  const kept = truncated ? kinds.slice(0, cap) : kinds;

  // git is asked by where the entries really are, so a listing reached
  // through a link inside the root still gets an answer.
  const realDir = path.relative(realRoot, where.abs).split(path.sep).join('/');
  // A leading colon would be read as pathspec magic; "./" keeps it a name.
  const realRel = (name: string) => {
    const rel = realDir ? `${realDir}/${name}` : name;
    return rel.startsWith(':') ? `./${rel}` : rel;
  };

  const [ignored, entries] = await Promise.all([
    git ? ignoredAmong(git, kept.map((k) => realRel(k.name))) : Promise.resolve(null),
    Promise.all(
      kept.map(async ({ name, kind }): Promise<FileEntry> => {
        const abs = path.join(where.abs, name);
        const entry: FileEntry = { name, path: where.rel ? `${where.rel}/${name}` : name, kind, ignored: false };
        if (kind === 'file') {
          try {
            entry.size = (await fs.lstat(abs)).size;
          } catch {
            // gone since the listing; it keeps its row without a size
          }
        } else if (kind === 'symlink') {
          entry.linkTo = await linkTarget(realRoot, abs);
        }
        return entry;
      }),
    ),
  ]);

  if (ignored) for (const entry of entries) entry.ignored = ignored.has(realRel(entry.name));
  return { ok: true, dir: where.rel, entries, truncated, ignoreChecked: ignored !== null };
}
