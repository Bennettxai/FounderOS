/**
 * A diff pane: one changed file against the base branch or the last commit,
 * as main's `git.diff` gives it. Read-only. Opened from the Changes tab
 * (open-panes.ts) as a preview that the next file reuses until it is pinned.
 *
 * It asks again when the changes list says the file's state moved (its
 * status or its counts), and when the panel's refresh button is pressed. Main
 * sends no content hash, so an edit that leaves both counts as they were is
 * only picked up by the refresh button.
 *
 * Layout and states follow Paradev's DiffPane (apps/desktop/.../hooks/
 * usePaneRegistry/components/DiffPane, MIT, see THIRD_PARTY_NOTICES.md); the
 * drawing is @pierre/diffs, loaded on first use (code-surface.tsx).
 */
import type { RendererContext } from '@superset/panes';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@superset/ui/dropdown-menu';
import { Binary, CircleAlert, Ellipsis, Equal } from 'lucide-react';
import { lazy, Suspense, useRef, useState } from 'react';
import { founderos } from '../../api';
import type { DiffPaneData, PaneData } from '../pane-data';
import { fingerprintFor } from './changes-model';
import { statusLabel } from './marks';
import { PaneLoading, PaneNotice, PanePlaceholder, SurfaceBoundary } from './pane-parts';
import { DIFF_STYLES, type DiffStyle } from './panel-prefs';
import { panelPrefs, useChanges, usePanelPrefs } from './panel-store';
import { useLoaded } from './use-loaded';
import { diffView } from './view-states';

const DiffSurface = lazy(() => import('./code-surface').then((m) => ({ default: m.DiffSurface })));

const SCOPE_WORDS = { all: 'the base branch', uncommitted: 'the last commit' } as const;

export function DiffPane({ context }: { context: RendererContext<PaneData> }) {
  // The registry draws this for diff panes only.
  const data = context.pane.data as DiffPaneData;
  const { root, path, scope } = data;
  const prefs = usePanelPrefs();
  const [collapsed, setCollapsed] = useState(false);

  // What the changes list last said about this file. When the list cannot say
  // (no list yet, another scope), the last thing it did say stands.
  const entry = useChanges(root);
  const said = fingerprintFor(entry?.changes ?? null, path, scope);
  const lastSaid = useRef(said);
  if (said !== null) lastSaid.current = said;

  const identity = `${root}\n${scope}\n${path}`;
  const { result, error, retry } = useLoaded(identity, `${lastSaid.current ?? ''}#${entry?.manual ?? 0}`, () => founderos.git.diff({ root, path, scope }));
  const view = diffView(result, error);

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-background" data-diff-pane="" data-diff-state={view.kind} data-diff-style={prefs.diffStyle}>
      {view.kind === 'loading' && <PaneLoading message="Loading diff…" />}
      {view.kind === 'error' && <PanePlaceholder state="error" icon={<CircleAlert />} message="Unable to load diff" detail={view.message} onRetry={retry} />}
      {view.kind === 'binary' && (
        <PanePlaceholder state="binary" icon={<Binary />} message="Binary file" detail={`${statusLabel(view.status)}. Its contents are not shown as text.`} />
      )}
      {view.kind === 'same' && (
        <PanePlaceholder
          state="same"
          icon={<Equal />}
          message="No text changes"
          detail={`${statusLabel(view.status)}, but its text is the same as in ${SCOPE_WORDS[scope]} (an empty file, or only its mode changed).`}
        />
      )}
      {view.kind === 'diff' && (
        <>
          {view.truncated && (
            <PaneNotice>Part of this diff is over the size limit. It is drawn from git's patch, which may stop short, and its unchanged lines cannot be opened up.</PaneNotice>
          )}
          <div className="h-full min-h-0 w-full flex-1 overflow-y-auto overflow-x-clip overscroll-contain [overflow-anchor:none]" data-diff-scroll="">
            <SurfaceBoundary
              resetKey={`${identity}\n${view.patch.length}\n${view.source}`}
              fallback={(err) => <PanePlaceholder state="error" icon={<CircleAlert />} message="This diff could not be drawn" detail={err.message} onRetry={retry} />}
            >
              <Suspense fallback={<PaneLoading message="Loading diff…" />}>
                <DiffSurface view={view} diffStyle={prefs.diffStyle} collapsed={collapsed} onToggleCollapsed={() => setCollapsed((c) => !c)} />
              </Suspense>
            </SurfaceBoundary>
          </div>
        </>
      )}
    </div>
  );
}

const STYLE_LABELS: Record<DiffStyle, string> = { unified: 'Unified view', split: 'Split view' };

/** The "more" button in a diff pane's header: how diffs are laid out. Paradev's DiffPaneMoreMenu, layout only. */
export function DiffPaneMenu() {
  const prefs = usePanelPrefs();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="More options"
          data-diff-menu=""
          // A click on the pane's header keeps the pane; choosing a layout is not that.
          onClick={(event) => event.stopPropagation()}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-fill-hover hover:text-foreground data-[state=open]:bg-fill-hover data-[state=open]:text-foreground"
        >
          <Ellipsis className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52" onClick={(event) => event.stopPropagation()}>
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Layout</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={prefs.diffStyle} onValueChange={(next) => panelPrefs.set({ diffStyle: next as DiffStyle })}>
          {DIFF_STYLES.map((style) => (
            <DropdownMenuRadioItem key={style} value={style} data-diff-style-option={style}>
              {STYLE_LABELS[style]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
