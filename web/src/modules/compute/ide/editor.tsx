import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { Download, RotateCw, Save } from 'lucide-react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { CodeEditor } from '@/components/ui/code-editor';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { FileTree, type TreeNode } from '@/components/ui/file-tree';
import { Skeleton } from '@/components/ui/skeleton';
import { Muted, Small } from '@/components/ui/typography';
import { sizeText, type FileSource, type IdeEntry } from './files';

/**
 * The IDE editor (W13-16, W13-18): the kit's file tree and the kit's
 * CodeEditor (L-W13-2, Monaco from the app bundle, never a CDN). Loaded with
 * the Editor tab only (React.lazy), and Monaco itself only when a file opens,
 * so no other route pays for it.
 *
 * - Text files up to 2 MB open; larger or binary ones offer Download where
 *   the file can leave the machine.
 * - Save carries the file's tag. A change made underneath answers
 *   file_changed, and the editor offers Reload or Overwrite.
 * - Leaving the page, or opening another file, with unsaved changes asks
 *   first. Switching to another tab keeps the edit: the editor stays mounted.
 * - Cmd S (Ctrl S) saves. The text is read-only while a save is in flight,
 *   so what is saved is what was on screen.
 * - 2.1 has no delete.
 */

type Open =
  | { state: 'loading'; path: string }
  | { state: 'text'; path: string; text: string; saved: string; etag: string | null; size: number }
  | { state: 'too_large' | 'binary'; path: string; size: number }
  | { state: 'error'; path: string; message: string };

function node(f: IdeEntry, children: Record<string, IdeEntry[]>, loading: Set<string>): TreeNode {
  if (!f.isDir) return { id: f.path, name: f.name, kind: 'file', badge: <Small>{sizeText(f.size)}</Small> };
  const kids = children[f.path];
  return { id: f.path, name: f.name, kind: 'folder', loading: loading.has(f.path), children: kids ? kids.map((k) => node(k, children, loading)) : [] };
}

export default function IdeEditor({ source, testId = 'ide-editor' }: { source: FileSource; testId?: string }) {
  const listing = useQuery({
    queryKey: ['ide-files', source.key],
    queryFn: async () => {
      const root = await source.root();
      return { root, items: await source.list(root.path) };
    },
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const root = listing.data?.root ?? null;
  const top = listing.data?.items ?? null;
  const [children, setChildren] = React.useState<Record<string, IdeEntry[]>>({});
  const [loading, setLoading] = React.useState<Set<string>>(new Set());
  const [expandError, setListError] = React.useState<string | null>(null);
  const listError = listing.error ? listing.error.message : expandError;
  const [open, setOpen] = React.useState<Open | null>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [conflict, setConflict] = React.useState<{ currentEtag: string | null } | null>(null);
  const [savedAt, setSavedAt] = React.useState<number | null>(null);
  const [askSwitch, setAskSwitch] = React.useState<IdeEntry | null>(null);

  const entries = React.useMemo(() => {
    const m = new Map<string, IdeEntry>();
    for (const f of [...(top ?? []), ...Object.values(children).flat()]) m.set(f.path, f);
    return m;
  }, [top, children]);

  const dirty = open?.state === 'text' && open.text !== open.saved;

  const openFile = React.useCallback(
    async (f: IdeEntry) => {
      setSelected(f.path);
      setOpen({ state: 'loading', path: f.path });
      setSaveError(null);
      setConflict(null);
      setSavedAt(null);
      try {
        const r = await source.read(f.path, f.size);
        if (r.kind === 'text') setOpen({ state: 'text', path: f.path, text: r.text, saved: r.text, etag: r.etag, size: r.size });
        else setOpen({ state: r.kind, path: f.path, size: r.size });
      } catch (e) {
        setOpen({ state: 'error', path: f.path, message: e instanceof Error ? e.message : 'Opening the file failed.' });
      }
    },
    [source],
  );

  /** `text` is the editor's own value when Cmd S fires before React has seen the last keystroke. */
  const save = async (etag: string | null, text?: string) => {
    if (open?.state !== 'text') return;
    const body = text ?? open.text;
    setSaving(true);
    setSaveError(null);
    try {
      const r = await source.write(open.path, body, etag);
      if (r.kind === 'conflict') {
        setConflict({ currentEtag: r.currentEtag });
        return;
      }
      setConflict(null);
      setOpen({ ...open, text: body, saved: body, etag: r.etag, size: r.size });
      setSavedAt(Date.now());
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'Saving failed.');
    } finally {
      setSaving(false);
    }
  };

  const blocker = useBlocker({ shouldBlockFn: () => dirty, enableBeforeUnload: () => dirty, withResolver: true });

  const nodes = (top ?? []).map((f) => node(f, children, loading));
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(200px,280px)_1fr]" data-testid={testId} data-dirty={dirty || undefined}>
      <div className="flex min-w-0 flex-col gap-2">
        {listError ? (
          <ErrorLine
            align="start"
            action={
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setListError(null);
                  setChildren({});
                  void listing.refetch();
                }}
              >
                <RotateCw /> Retry
              </Button>
            }
          >
            {listError}
          </ErrorLine>
        ) : top === null ? (
          <Skeleton shape="input" />
        ) : nodes.length === 0 ? (
          <Muted data-testid="ide-editor-empty">{root?.label ?? 'This folder'} is empty.</Muted>
        ) : (
          <FileTree
            label={root?.label ?? 'Files'}
            nodes={nodes}
            selectedId={selected}
            onSelect={(n) => {
              const f = entries.get(n.id);
              if (!f || f.isDir) return;
              if (dirty && f.path !== open?.path) setAskSwitch(f);
              else if (f.path !== open?.path) void openFile(f);
            }}
            onExpand={async (n) => {
              if (n.kind !== 'folder' || children[n.id]) return;
              setLoading((s) => new Set(s).add(n.id));
              try {
                const items = await source.list(n.id);
                setChildren((m) => ({ ...m, [n.id]: items }));
              } catch (e) {
                setListError(e instanceof Error ? e.message : 'Listing failed.');
              } finally {
                setLoading((s) => {
                  const x = new Set(s);
                  x.delete(n.id);
                  return x;
                });
              }
            }}
          />
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {!open ? (
          <Empty data-testid="ide-editor-none">
            <EmptyHeader>
              <EmptyTitle>Pick a file</EmptyTitle>
              <EmptyDescription>Text files up to 2 MB open here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : open.state === 'loading' ? (
          <Skeleton shape="input" />
        ) : open.state === 'error' ? (
          <ErrorLine align="start">{open.message}</ErrorLine>
        ) : open.state === 'text' ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-cap" data-testid="ide-editor-path">
                {open.path}
              </span>
              <Small data-testid="ide-editor-state">{dirty ? 'Unsaved changes' : savedAt ? 'Saved' : sizeText(open.size)}</Small>
              <Button size="sm" disabled={!dirty || saving} busy={saving} onClick={() => void save(open.etag)} data-testid="ide-editor-save">
                <Save /> Save
              </Button>
            </div>
            {conflict ? (
              <Alert tone="warn" live data-testid="ide-editor-conflict">
                <AlertTitle>This file changed since you opened it</AlertTitle>
                <AlertDescription>Reload it to see the new version and lose your edits, or overwrite it with yours.</AlertDescription>
                <AlertAction>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const f = entries.get(open.path) ?? { name: open.path, path: open.path, isDir: false, size: open.size };
                      void openFile(f);
                    }}
                    data-testid="ide-editor-reload"
                  >
                    Reload
                  </Button>
                  <Button size="sm" variant="danger" busy={saving} onClick={() => void save(conflict.currentEtag)} data-testid="ide-editor-overwrite">
                    Overwrite
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}
            {saveError ? <ErrorLine live>{saveError}</ErrorLine> : null}
            <div data-testid="ide-editor-text">
              <CodeEditor
                key={open.path}
                value={open.text}
                savedValue={open.saved}
                fileName={open.path}
                label={`Edit ${open.path}`}
                readOnly={saving}
                onChange={(text) => setOpen((o) => (o?.state === 'text' && o.path === open.path ? { ...o, text } : o))}
                onSave={(text) => {
                  if (text !== open.saved && !saving) void save(open.etag, text);
                }}
                height={480}
              />
            </div>
          </>
        ) : (
          <Empty data-testid="ide-editor-download">
            <EmptyHeader>
              <EmptyTitle>{open.state === 'binary' ? "This file isn't text" : 'This file is too large to edit here'}</EmptyTitle>
              <EmptyDescription>
                {open.path} is {sizeText(open.size)}.{' '}
                {source.download ? 'Download it to open it on this Mac.' : 'It is on this Mac; open it with another app.'}
              </EmptyDescription>
            </EmptyHeader>
            {source.download ? (
              <div>
                <Button variant="outline" onClick={() => void source.download?.(open.path)} data-testid="ide-editor-download-button">
                  <Download /> Download
                </Button>
              </div>
            ) : null}
          </Empty>
        )}
      </div>
      <AlertDialog open={askSwitch !== null} onOpenChange={(o) => !o && setAskSwitch(null)}>
        <AlertDialogContent data-testid="ide-editor-ask-switch">
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>{open?.path} has changes you haven't saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="danger"
              onAction={() => {
                const f = askSwitch;
                setAskSwitch(null);
                if (f) void openFile(f);
              }}
            >
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={blocker.status === 'blocked'} onOpenChange={(o) => !o && blocker.status === 'blocked' && blocker.reset()}>
        <AlertDialogContent data-testid="ide-editor-ask-leave">
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>{open?.path} has changes you haven't saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="danger" onAction={() => {
                if (blocker.status === 'blocked') blocker.proceed();
              }}>
              Leave
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
