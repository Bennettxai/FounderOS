/**
 * The Files tab's bookkeeping: which paths the tree holds, which folders have
 * been listed, which are waiting to be opened. The tree itself (expansion,
 * rows, keyboard) belongs to @pierre/trees; this only decides what to add to
 * it and which folder to ask main for, one `files.list` per opened folder.
 *
 * Tree paths are Pierre's: a folder ends with a slash ("src/"), a file does
 * not. Folders in `loaded` / `candidates` / `inflight` are main's: relative to
 * the root with no trailing slash, "" for the root.
 *
 * The shape (known paths, loaded folders, a small set of unloaded candidates
 * checked on each tree change) follows Paradev's useFilesTabBridge (MIT, see
 * THIRD_PARTY_NOTICES.md); the code is ours and has no file-watching.
 */
import type { FileEntry, FilesListResult } from '../../../shared/workspace-data';

export type TreeBook = {
  /** Every path in the tree. */
  known: Set<string>;
  /** Tree path → what main said about it. */
  entries: Map<string, FileEntry>;
  /** Folders whose children are in the tree. */
  loaded: Set<string>;
  /** Folders in the tree that have not been listed yet. */
  candidates: Set<string>;
  /** Folders being asked for right now. */
  inflight: Set<string>;
  /** Folders main cut at its cap. */
  truncated: Set<string>;
};

export function createTreeBook(): TreeBook {
  return { known: new Set(), entries: new Map(), loaded: new Set(), candidates: new Set(), inflight: new Set(), truncated: new Set() };
}

/** A link opens like a folder only when it leads to one inside the workspace (main follows those). */
function opensAsFolder(entry: FileEntry): boolean {
  return entry.kind === 'dir' || (entry.kind === 'symlink' && entry.linkTo === 'dir');
}

export function treePath(entry: FileEntry): string {
  return opensAsFolder(entry) ? `${entry.path}/` : entry.path;
}

/** "src/deep/" → "src/deep". */
export function dirOfTreePath(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}

function forget(book: TreeBook, path: string): void {
  book.known.delete(path);
  book.entries.delete(path);
  if (!path.endsWith('/')) return;
  const dir = dirOfTreePath(path);
  for (const set of [book.loaded, book.candidates, book.inflight, book.truncated]) {
    for (const d of [...set]) if (d === dir || d.startsWith(path)) set.delete(d);
  }
  for (const p of [...book.known]) {
    if (p.startsWith(path)) {
      book.known.delete(p);
      book.entries.delete(p);
    }
  }
}

/**
 * Take one listing in. Returns what to add to the tree and what to remove
 * from it (a removed folder takes everything under it along).
 */
export function applyListing(book: TreeBook, listing: Extract<FilesListResult, { ok: true }>): { add: string[]; remove: string[] } {
  const dir = listing.dir;
  const prefix = dir === '' ? '' : `${dir}/`;
  const now = new Map(listing.entries.map((entry) => [treePath(entry), entry] as const));

  // What the tree holds directly inside this folder and the listing no longer does.
  const remove: string[] = [];
  for (const path of [...book.known]) {
    if (!path.startsWith(prefix) || now.has(path)) continue;
    const rest = dirOfTreePath(path).slice(prefix.length);
    if (rest === '' || rest.includes('/')) continue;
    remove.push(path);
  }
  for (const path of remove) forget(book, path);

  const add: string[] = [];
  for (const [path, entry] of now) {
    if (!book.known.has(path)) {
      add.push(path);
      book.known.add(path);
      if (path.endsWith('/')) book.candidates.add(dirOfTreePath(path));
    }
    book.entries.set(path, entry);
  }

  book.loaded.add(dir);
  book.candidates.delete(dir);
  book.inflight.delete(dir);
  if (listing.truncated) book.truncated.add(dir);
  else book.truncated.delete(dir);
  return { add, remove };
}

/** The folders to ask main for: open in the tree, not listed yet, not being asked for. */
export function dirsToFetch(book: TreeBook, isExpanded: (treePath: string) => boolean): string[] {
  const out: string[] = [];
  for (const dir of book.candidates) {
    if (book.inflight.has(dir)) continue;
    if (isExpanded(`${dir}/`)) out.push(dir);
  }
  return out;
}

export function entryAt(book: TreeBook, path: string): FileEntry | null {
  return book.entries.get(path) ?? null;
}

/** The tree paths git ignores, to draw them dimmed. */
export function ignoredPaths(book: TreeBook): string[] {
  const out: string[] = [];
  for (const [path, entry] of book.entries) if (entry.ignored) out.push(path);
  return out;
}

/** What a link's row says; null for anything that is not a link. */
export function linkNote(entry: FileEntry): string | null {
  if (entry.kind !== 'symlink') return null;
  switch (entry.linkTo) {
    case 'dir':
      return 'Link to a folder';
    case 'file':
      return 'Link to a file';
    case 'outside':
      return 'Link that leads outside this workspace';
    case 'missing':
      return 'Link to something that is not there';
    default:
      return 'Link';
  }
}
