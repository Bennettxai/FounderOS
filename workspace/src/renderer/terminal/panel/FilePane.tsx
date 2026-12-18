/**
 * A file viewer pane: one file of the workspace as main's `files.read` gives
 * it, with line numbers and syntax highlighting. Read-only. Opened from the
 * Files tab (open-panes.ts) as a preview that the next file reuses until it
 * is pinned.
 *
 * It reads the file again when the changes list says the file's state moved
 * and when the panel's refresh button is pressed.
 *
 * Paradev's file pane is an editor; this is only its read view (the pane
 * layout follows apps/desktop/.../usePaneRegistry/components/FilePane, MIT,
 * see THIRD_PARTY_NOTICES.md). The drawing is @pierre/diffs, loaded on first
 * use (code-surface.tsx).
 */
import type { RendererContext } from '@superset/panes';
import { Binary, CircleAlert, FileText } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { founderos } from '../../api';
import type { FilePaneData, PaneData } from '../pane-data';
import { fileFingerprint } from './changes-model';
import { PaneLoading, PaneNotice, PanePlaceholder, SurfaceBoundary } from './pane-parts';
import { useChanges } from './panel-store';
import { useLoaded } from './use-loaded';
import { fileView, formatBytes } from './view-states';

const FileSurface = lazy(() => import('./code-surface').then((m) => ({ default: m.FileSurface })));

export function FilePane({ context }: { context: RendererContext<PaneData> }) {
  // The registry draws this for file panes only.
  const data = context.pane.data as FilePaneData;
  const { root, path } = data;

  const entry = useChanges(root);
  const list = entry?.changes && entry.changes.ok && entry.changes.isRepo ? entry.changes : null;
  const changed = list?.files.find((f) => f.path === path);
  const said = changed ? fileFingerprint(changed) : '';

  const identity = `${root}\n${path}`;
  const { result, error, retry } = useLoaded(identity, `${said}#${entry?.manual ?? 0}`, () => founderos.files.read({ root, path }));
  const view = fileView(result, error);

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-background" data-file-pane="" data-file-state={view.kind}>
      {view.kind === 'loading' && <PaneLoading message="Loading file…" />}
      {view.kind === 'error' && <PanePlaceholder state="error" icon={<CircleAlert />} message="Unable to open file" detail={view.message} onRetry={retry} />}
      {view.kind === 'binary' && <PanePlaceholder state="binary" icon={<Binary />} message="Binary file" detail={`${formatBytes(view.size)}. Its contents are not shown as text.`} />}
      {view.kind === 'empty' && <PanePlaceholder state="empty" icon={<FileText />} message="Empty file" />}
      {view.kind === 'text' && (
        <>
          {view.notice && <PaneNotice>{view.notice}</PaneNotice>}
          <div className="h-full min-h-0 w-full flex-1 overflow-auto overscroll-contain [overflow-anchor:none]" data-file-scroll="" data-file-lines={view.lines}>
            <SurfaceBoundary
              resetKey={`${identity}\n${view.text.length}`}
              fallback={(err) => <PanePlaceholder state="error" icon={<CircleAlert />} message="This file could not be drawn" detail={err.message} onRetry={retry} />}
            >
              <Suspense fallback={<PaneLoading message="Loading file…" />}>
                <FileSurface path={view.path} text={view.text} />
              </Suspense>
            </SurfaceBoundary>
          </div>
        </>
      )}
    </div>
  );
}
