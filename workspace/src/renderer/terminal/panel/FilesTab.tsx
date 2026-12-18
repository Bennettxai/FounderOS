/**
 * The Files tab of the right panel: the workspace's folder as a tree. A click
 * on a file opens it in the centre as a preview; a double click keeps it.
 * Read-only: no new file, rename or delete here.
 *
 * The header row follows Paradev's Files tab header and its
 * FilesTabHeaderButton (apps/desktop/.../WorkspaceSidebar/components/
 * FilesTab, MIT, see THIRD_PARTY_NOTICES.md), minus New File and New Folder.
 * The tree itself is file-tree.tsx, loaded on first use.
 */
import { Button } from '@superset/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@superset/ui/tooltip';
import { CircleAlert, FoldVertical, Loader2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { PaneStore } from '../commands';
import type { ChangesEntry } from './changes-hub';
import { statusEntries } from './changes-model';
import type { FileTreeHandle, FileTreeInfo } from './file-tree';
import { openFilePane } from './open-panes';
import { baseName } from './paths';

const FileTreeView = lazy(() => import('./file-tree'));

const NO_INFO: FileTreeInfo = { loaded: false, entries: 0, loading: 0, truncated: 0, failed: null };

function Loading() {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground" data-files-loading="">
      <Loader2 className="size-3.5 animate-spin" />
      Loading files...
    </div>
  );
}

export function FilesTab({ root, entry, store, refreshSeq }: { root: string; entry: ChangesEntry | null; store: PaneStore; refreshSeq: number }) {
  const tree = useRef<FileTreeHandle>(null);
  const [info, setInfo] = useState<FileTreeInfo>(NO_INFO);

  const changes = entry?.changes && entry.changes.ok && entry.changes.isRepo ? entry.changes : null;
  const statuses = useMemo(() => (changes ? statusEntries(changes.files) : []), [changes]);

  // The panel's refresh button lists the open folders again.
  const seen = useRef(refreshSeq);
  useEffect(() => {
    if (seen.current === refreshSeq) return;
    seen.current = refreshSeq;
    tree.current?.refresh();
  }, [refreshSeq]);

  const rootFailed = info.failed?.dir === '' && !info.loaded;
  const state = rootFailed ? 'error' : !info.loaded ? 'loading' : info.entries === 0 ? 'empty' : 'tree';

  return (
    <div className="flex h-full min-h-0 flex-col" data-files-tab="" data-files-state={state} data-files-entries={info.entries} data-files-loading-dirs={info.loading}>
      <div className="flex h-8 shrink-0 items-center gap-1 bg-background pr-1 pl-3" data-files-header="">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground" title={root}>
          {baseName(root) || root}
        </span>
        {info.loading > 0 && info.loaded && <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              aria-label="Collapse All"
              data-files-collapse=""
              onClick={() => tree.current?.collapseAll()}
            >
              <FoldVertical className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Collapse All</TooltipContent>
        </Tooltip>
      </div>

      {/* The tree is always mounted: it is what loads. A state that is not a tree lies over it. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Suspense fallback={null}>
          <FileTreeView
            key={root}
            root={root}
            statuses={statuses}
            handle={tree}
            onInfo={setInfo}
            onOpenFile={(path, pin) => {
              openFilePane(store, { root, path }, { pin });
            }}
          />
        </Suspense>
        {state !== 'tree' && (
          <div className="absolute inset-0 flex flex-col bg-background">
            {state === 'loading' && <Loading />}
            {state === 'empty' && (
              <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground" data-files-empty="">
                This folder is empty
              </div>
            )}
            {state === 'error' && (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground" data-files-error="">
                <CircleAlert className="size-5" />
                <span>Unable to list this folder</span>
                <span className="cursor-text select-text text-xs text-muted-foreground/70">{info.failed?.error}</span>
                <Button variant="outline" size="xs" onClick={() => tree.current?.retry()}>
                  Retry
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {info.loaded && (info.truncated > 0 || (info.failed && !rootFailed)) && (
        <div className="flex shrink-0 flex-col gap-1 border-t border-border bg-muted/30 px-3 py-1.5 text-[11px] leading-4 text-muted-foreground" data-files-notes="">
          {info.truncated > 0 && (
            <span data-files-truncated="">
              {info.truncated === 1 ? 'One folder holds' : `${info.truncated} folders hold`} more entries than can be listed: only the first of them are shown.
            </span>
          )}
          {info.failed && !rootFailed && (
            <span className="flex items-center gap-1.5 text-foreground" data-files-failed="">
              <CircleAlert className="size-3 shrink-0" />
              <span className="min-w-0 flex-1 cursor-text select-text">A folder could not be listed: {info.failed.error}</span>
              <Button variant="outline" size="xs" className="h-5 px-1.5 text-[11px]" onClick={() => tree.current?.retry()}>
                Retry
              </Button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
