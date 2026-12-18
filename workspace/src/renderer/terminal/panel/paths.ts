/**
 * How the right panel words a file path: the folder dimmed and then the name,
 * what a renamed row shows before its arrow, and the changed files grouped
 * under their folders.
 *
 * Adapted from Paradev (MIT, see THIRD_PARTY_NOTICES.md):
 * apps/desktop/src/renderer/lib/splitPath, and `renameSourceLabel` /
 * `groupFilesByFolder` from .../_dashboard/components/ChangedFileRow and
 * ChangedFileFolderList. Rewritten for our `ChangedFile`; same results.
 */

export type SplitPath = {
  /** The containing folder with its trailing slash; "" at the top level. */
  dir: string;
  name: string;
};

export function splitPath(path: string): SplitPath {
  const cut = path.lastIndexOf('/');
  return cut === -1 ? { dir: '', name: path } : { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) };
}

export function baseName(path: string): string {
  return splitPath(path).name;
}

/**
 * What a renamed file was, as briefly as it can be said: its old name, or,
 * when only the folder changed, the folder it was in ("./" for the top level).
 */
export function renameSourceLabel(path: string, oldPath: string): string {
  const now = splitPath(path);
  const was = splitPath(oldPath);
  if (was.name !== now.name) return was.name;
  return was.dir || './';
}

export type FolderGroup<T> = {
  /** With its trailing slash; "" for the top level. */
  folder: string;
  files: T[];
};

/** Files under their parent folder: the top level first, then folders by path; files by name. */
export function groupFilesByFolder<T extends { path: string }>(files: readonly T[]): Array<FolderGroup<T>> {
  const groups = new Map<string, T[]>();
  for (const file of files) {
    const { dir } = splitPath(file.path);
    const group = groups.get(dir);
    if (group) group.push(file);
    else groups.set(dir, [file]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === b ? 0 : a === '' ? -1 : b === '' ? 1 : a < b ? -1 : 1))
    .map(([folder, list]) => ({
      folder,
      files: [...list].sort((a, b) => {
        const x = baseName(a.path);
        const y = baseName(b.path);
        return x < y ? -1 : x > y ? 1 : 0;
      }),
    }));
}
