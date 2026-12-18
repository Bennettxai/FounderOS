/**
 * The workspace's folder as a tree, drawn by @pierre/trees (the library
 * Paradev's Files tab uses): rows, icons by file type, keyboard, sticky
 * folders. A folder is listed the first time it is opened, with one
 * `files.list`; tree-book.ts keeps track of what has been listed.
 *
 * Marks: an entry git ignores is dimmed (the library's "ignored" status), a
 * changed file carries its status colour, a link has an arrow after its name
 * with what it leads to as its tooltip.
 *
 * This module is the only one that imports the library and is loaded with
 * `import()` the first time the Files tab is shown (FilesTab.tsx). The
 * library draws in a shadow root styled with a constructed stylesheet; it
 * needs nothing the renderer's Content-Security-Policy refuses.
 *
 * The options, the style variables, the lazy loading on expansion and the
 * row-click handling follow Paradev's FilesTab, useFilesTabBridge and
 * lib/pierreTree (MIT, see THIRD_PARTY_NOTICES.md). Left out: creating,
 * renaming, deleting and dragging files, search, and file watching.
 */
import type { FileTreeDirectoryHandle, FileTreeItemHandle } from '@pierre/trees';
import { FileTree, useFileTree } from '@pierre/trees/react';
import { useCallback, useEffect, useImperativeHandle, useRef, type CSSProperties, type MouseEvent, type Ref } from 'react';
import type { ChangeStatus, FilesListResult } from '../../../shared/workspace-data';
import { founderos } from '../../api';
import { applyListing, createTreeBook, dirOfTreePath, dirsToFetch, entryAt, ignoredPaths, linkNote, type TreeBook } from './tree-book';

/** Paradev's `createPierreTreeStyle({ levelIndent: 10 })`, with TERMINAL's tokens. */
const TREE_STYLE = {
  '--trees-level-gap-override': '10px',
  '--trees-padding-inline-override': '0',
  '--trees-item-margin-x-override': '0',
  '--trees-item-padding-x-override': 'calc(var(--spacing) * 3)',
  '--trees-item-row-gap-override': 'calc(var(--spacing) * 1.5)',
  '--trees-icon-width-override': 'calc(var(--spacing) * 3.5)',
  '--trees-border-radius-override': '0',
  '--trees-bg-override': 'var(--background)',
  '--trees-fg-override': 'var(--foreground)',
  '--trees-fg-muted-override': 'var(--muted-foreground)',
  '--trees-bg-muted-override': 'color-mix(in oklab, var(--accent) 50%, transparent)',
  '--trees-accent-override': 'var(--accent)',
  '--trees-border-color-override': 'var(--border)',
  '--trees-selected-bg-override': 'var(--accent)',
  '--trees-selected-fg-override': 'var(--accent-foreground)',
  '--trees-selected-focused-border-color-override': 'var(--ring)',
  '--trees-focus-ring-color-override': 'var(--ring)',
  '--trees-focus-ring-offset-override': '0px',
  '--trees-status-added-override': 'oklch(0.627 0.194 149.214)',
  '--trees-status-untracked-override': 'oklch(0.627 0.194 149.214)',
  '--trees-status-modified-override': 'oklch(0.681 0.162 75.834)',
  '--trees-status-deleted-override': 'oklch(0.577 0.245 27.325)',
  '--trees-status-renamed-override': 'oklch(0.6 0.118 244.557)',
  '--trees-status-ignored-override': 'var(--muted-foreground)',
  '--trees-font-size-override': 'var(--text-xs)',
} as CSSProperties;

/** Paradev's PIERRE_TREE_UNSAFE_CSS. */
const TREE_UNSAFE_CSS = `
[data-item-section="content"] { flex: 1 1 auto; }
[data-item-section="decoration"] { flex: 0 0 auto; white-space: nowrap; }
[data-truncate-marker-cell] { line-height: calc(var(--trees-row-height) * 1.5); }
[data-truncate-marker] { line-height: var(--trees-row-height); }
`;

export type FileTreeInfo = {
  /** The root has been listed. */
  loaded: boolean;
  /** Entries in the tree so far. */
  entries: number;
  /** Folders being listed right now. */
  loading: number;
  /** Folders main cut at its cap. */
  truncated: number;
  /** Why a folder could not be listed: the folder ("" is the root) and main's sentence. */
  failed: { dir: string; error: string } | null;
};

export type FileTreeHandle = {
  /** List every folder that has been listed again, and drop what is gone. */
  refresh(): void;
  collapseAll(): void;
  /** Ask again for the folder that failed. */
  retry(): void;
};

export type FileTreeProps = {
  root: string;
  /** The changed files, for their status colour. */
  statuses: ReadonlyArray<{ path: string; status: ChangeStatus }>;
  onOpenFile(path: string, pin: boolean): void;
  onInfo(info: FileTreeInfo): void;
  handle: Ref<FileTreeHandle>;
};

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function asFolder(item: FileTreeItemHandle | null): FileTreeDirectoryHandle | null {
  return item !== null && item.isDirectory() ? (item as FileTreeDirectoryHandle) : null;
}

export default function FileTreeView({ root, statuses, onOpenFile, onInfo, handle }: FileTreeProps) {
  const book = useRef<TreeBook>(createTreeBook());
  const failed = useRef<FileTreeInfo['failed']>(null);
  // Bumped on every workspace change: an answer that was asked before it is dropped.
  const version = useRef(0);
  const statusesRef = useRef(statuses);
  statusesRef.current = statuses;
  const report = useRef(onInfo);
  report.current = onInfo;

  const { model } = useFileTree({
    paths: [],
    initialExpansion: 'closed',
    search: false,
    unsafeCSS: TREE_UNSAFE_CSS,
    gitStatus: [],
    icons: { set: 'complete', colored: true },
    itemHeight: 28,
    overscan: 10,
    stickyFolders: true,
    renderRowDecoration: ({ item }) => {
      const entry = entryAt(book.current, item.path);
      const note = entry ? linkNote(entry) : null;
      return note ? { text: '→', title: note } : null;
    },
  });

  const publish = useCallback(() => {
    const b = book.current;
    report.current({ loaded: b.loaded.has(''), entries: b.known.size, loading: b.inflight.size, truncated: b.truncated.size, failed: failed.current });
  }, []);

  const paintStatus = useCallback(() => {
    model.setGitStatus([
      ...ignoredPaths(book.current).map((path) => ({ path, status: 'ignored' as const })),
      ...statusesRef.current.map(({ path, status }) => ({ path, status })),
    ]);
  }, [model]);

  const fetchDir = useCallback(
    async (dir: string) => {
      const b = book.current;
      if (b.inflight.has(dir)) return;
      b.inflight.add(dir);
      const asked = version.current;
      publish();

      let result: FilesListResult;
      try {
        result = await founderos.files.list({ root, dir });
      } catch (err) {
        result = { ok: false, error: message(err) };
      }
      if (version.current !== asked) return;
      b.inflight.delete(dir);
      // The folder left the tree while main was answering (its parent was listed again without it).
      if (dir !== '' && !b.known.has(`${dir}/`)) return publish();

      if (!result.ok) {
        failed.current = { dir, error: result.error };
        publish();
        return;
      }
      if (failed.current?.dir === dir) failed.current = null;
      const ops = applyListing(b, result);
      try {
        model.batch([...ops.remove.map((path) => ({ type: 'remove' as const, path, recursive: true })), ...ops.add.map((path) => ({ type: 'add' as const, path }))]);
      } catch {
        // The tree refused an operation (a path that changed kind under it): rebuild it from what is known.
        model.resetPaths([...b.known]);
      }
      paintStatus();
      publish();
    },
    [model, root, paintStatus, publish],
  );

  // A workspace change starts the tree over.
  useEffect(() => {
    version.current += 1;
    book.current = createTreeBook();
    failed.current = null;
    model.resetPaths([]);
    void fetchDir('');
    return () => {
      version.current += 1;
    };
  }, [model, fetchDir]);

  // The library has no "expanded" event: on each change, look at the folders
  // not listed yet and list the ones that are now open.
  useEffect(() => {
    return model.subscribe(() => {
      const isOpen = (path: string) => asFolder(model.getItem(path))?.isExpanded() === true;
      for (const dir of dirsToFetch(book.current, isOpen)) void fetchDir(dir);
    });
  }, [model, fetchDir]);

  useEffect(() => {
    paintStatus();
  }, [paintStatus, statuses]);

  useImperativeHandle(
    handle,
    () => ({
      refresh() {
        failed.current = null;
        for (const dir of [...book.current.loaded]) void fetchDir(dir);
      },
      collapseAll() {
        for (const path of book.current.known) {
          if (!path.endsWith('/')) continue;
          const folder = asFolder(model.getItem(path));
          if (folder?.isExpanded()) folder.collapse();
        }
      },
      retry() {
        const dir = failed.current?.dir;
        if (dir === undefined) return;
        failed.current = null;
        void fetchDir(dir);
      },
    }),
    [model, fetchDir],
  );

  // A row lives in the library's shadow root; find it on the event's path.
  const rowOf = (event: MouseEvent): { path: string; folder: boolean } | null => {
    for (const node of event.nativeEvent.composedPath()) {
      if (!(node instanceof HTMLElement)) continue;
      const path = node.dataset.itemPath;
      if (path !== undefined) return { path, folder: node.dataset.itemType === 'folder' };
    }
    return null;
  };
  const open = (event: MouseEvent, pin: boolean) => {
    const row = rowOf(event);
    if (!row || row.folder || row.path.endsWith('/')) return;
    onOpenFile(dirOfTreePath(row.path), pin);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-file-tree="" onClickCapture={(event) => open(event, false)} onDoubleClickCapture={(event) => open(event, true)}>
      <FileTree model={model} className="min-h-0 flex-1" style={TREE_STYLE} />
    </div>
  );
}
