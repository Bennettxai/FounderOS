import * as React from 'react';
import { useLocation, useRouter } from '@tanstack/react-router';
import { AppWindow, ChevronDown, ChevronRight, Pin, PinOff } from 'lucide-react';
import { getWorkspaceId } from '@/api/workspace';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { useLaunch } from '@/app/frame/launchers';
import type { LauncherId } from '@/app/nav';
import { SetupLink } from '@/modules/connections/setup-link';
import { useModules } from './api';
import { useRowDrag } from './drag';
import { canPin, canWindow, groupRows, openableWindows, rowsOf, type AppRow, type WindowTarget } from './drawer-model';
import { AppIcon } from './icons';
import { openAsWindow, specFor } from './open';
import { useAppPins } from './pins';
import { filterRows } from './search';

/**
 * The Apps list (P-apps.md §3): one model for the drawer and the /apps
 * page. Rows in 2.1's sidebar order, a search field, state badges from the
 * registry, Open (the row, Enter), Open as window (Cmd Enter, the window
 * button), Pin and Unpin, and in the drawer a drag onto the canvas.
 */
export type AppsListProps = {
  /** The drawer allows dragging rows onto the canvas; the page doesn't. */
  variant: 'drawer' | 'page';
  /** Called after an action that leaves the drawer (Open, Open as window). */
  onDone?: () => void;
  autoFocus?: boolean;
};

export function AppsList({ variant, onDone, autoFocus }: AppsListProps) {
  const modules = useModules();
  const [query, setQuery] = React.useState('');
  const rows = React.useMemo(() => rowsOf(modules.data?.modules ?? []), [modules.data]);
  const shown = React.useMemo(() => filterRows(rows, query), [rows, query]);
  const groups = React.useMemo(() => groupRows(shown), [shown]);
  const focusable = React.useMemo(() => shown.filter((r) => r.state !== 'reserved'), [shown]);
  const [active, setActive] = React.useState(0);
  const listRef = React.useRef<HTMLDivElement>(null);
  const actions = useRowActions(onDone);

  const activeId = focusable[Math.min(active, focusable.length - 1)]?.id;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!focusable.length) return;
      const next = (active + (e.key === 'ArrowDown' ? 1 : -1) + focusable.length) % focusable.length;
      setActive(next);
      listRef.current?.querySelector<HTMLElement>(`[data-app-row="${focusable[next].id}"] [data-row-open]`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'Enter') {
      const row = focusable[Math.min(active, focusable.length - 1)];
      if (!row) return;
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) actions.openWindow(row, openableWindows(row)[0] ?? null);
      else actions.open(row);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid={`apps-list-${variant}`} onKeyDown={onKeyDown}>
      <Input
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        placeholder="Search apps"
        aria-label="Search apps"
        autoFocus={autoFocus}
        data-testid="apps-search"
        aria-controls="apps-rows"
        aria-activedescendant={activeId ? `apps-row-${activeId}` : undefined}
      />
      {modules.isError ? (
        <ErrorLine
          action={
            <Button size="sm" variant="ghost" onClick={() => void modules.refetch()}>
              Retry
            </Button>
          }
        >
          {modules.error.message}
        </ErrorLine>
      ) : !modules.data ? (
        <div className="flex flex-col gap-2" aria-busy data-testid="apps-loading">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <Empty data-testid="apps-empty">
          <EmptyHeader>
            <EmptyTitle>No app called '{query.trim()}'</EmptyTitle>
            <EmptyDescription>Try another name.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div ref={listRef} id="apps-rows" role="list" className="flex min-h-0 flex-col gap-3 overflow-y-auto" data-testid="apps-rows">
          {groups.map((g, gi) => (
            <section key={`${g.label ?? 'top'}-${gi}`} className="flex flex-col gap-0.5" data-group={g.label ?? ''}>
              {g.label ? <h3 className="m-0 px-2 pb-1 text-cap font-medium text-g-muted">{g.label}</h3> : null}
              {g.rows.map((r) => (
                <AppRowView key={r.id} row={r} variant={variant} active={r.id === activeId} actions={actions} onHover={() => setActive(Math.max(0, focusable.indexOf(r)))} />
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

type RowActions = ReturnType<typeof useRowActions>;

function useRowActions(onDone?: () => void) {
  const router = useRouter();
  const pathname = useLocation({ select: (l) => l.pathname });
  const launch = useLaunch();
  const pins = useAppPins();
  const open = (row: AppRow) => {
    if (row.state === 'reserved') return;
    if (row.launch) {
      void launch(row.launch as LauncherId);
      onDone?.();
      return;
    }
    if (!row.href) return;
    onDone?.();
    void router.navigate({ href: row.href });
  };
  return {
    pins,
    open,
    /** A drag onto the canvas closes the drawer, so the whole canvas is a drop target. */
    dragStart: () => onDone?.(),
    openWindow(row: AppRow, target: WindowTarget | null) {
      if (!target) {
        open(row);
        return;
      }
      const spec = specFor(row, target, getWorkspaceId());
      if (!spec) return;
      onDone?.();
      const onFail = (message: string) => toast({ title: `${target.title} did not open`, description: message, tone: 'warn', id: 'apps-open-window' });
      void openAsWindow(spec, { pathname, navigate: (href) => router.navigate({ href }), onFail }).then((r) => {
        if (r === 'no_canvas') toast({ title: 'The canvas is not ready', description: `${target.title} opens as a page instead.`, tone: 'warn', id: 'apps-open-window' });
        if (r === 'no_canvas' && target.path) void router.navigate({ href: target.path });
      });
    },
  };
}

function AppRowView({ row, variant, active, actions, onHover }: { row: AppRow; variant: AppsListProps['variant']; active: boolean; actions: RowActions; onHover: () => void }) {
  const reserved = row.state === 'reserved';
  const windows = openableWindows(row);
  const many = windows.length > 1;
  const [expanded, setExpanded] = React.useState(false);
  const spec = React.useMemo(() => (variant === 'drawer' && windows[0] ? specFor(row, windows[0], getWorkspaceId()) : null), [variant, windows, row]);
  const drag = useRowDrag(spec, actions.dragStart);
  const pinned = actions.pins.isPinned(row.id);

  return (
    <div
      role="listitem"
      id={`apps-row-${row.id}`}
      data-app-row={row.id}
      data-state={row.state}
      data-active={active ? '' : undefined}
      aria-disabled={reserved || undefined}
      className={cn('group flex flex-col rounded-nested', active && !reserved && 'bg-[var(--gl-row-hover-bg)]')}
      // Only a real pointer move picks the row: the sheet sliding in under a still pointer must not.
      onPointerMove={reserved ? undefined : (e) => (e.movementX || e.movementY ? onHover() : undefined)}
    >
      <div className="flex min-w-0 items-center gap-2 px-2 py-1.5">
        <button
          type="button"
          data-row-open
          disabled={reserved}
          className={cn('flex min-w-0 flex-1 items-center gap-2.5 text-start text-body text-g-ink outline-none focus-visible:glass-focus', reserved ? 'cursor-default text-g-muted' : 'cursor-pointer', spec && 'touch-none')}
          onClick={() => {
            if (drag.consumeDrag()) return;
            actions.open(row);
          }}
          onPointerDown={reserved ? undefined : drag.onPointerDown}
          onPointerMove={reserved ? undefined : drag.onPointerMove}
          onPointerUp={reserved ? undefined : drag.onPointerUp}
          onPointerCancel={reserved ? undefined : drag.onPointerCancel}
          title={reserved ? row.line : undefined}
        >
          <AppIcon id={row.icon} aria-hidden className="size-4 shrink-0 text-g-muted" />
          <span className="truncate">{row.name}</span>
          {row.state === 'needs_setup' ? (
            <Badge variant="outline" tone="warn" data-testid="apps-not-configured">
              Not configured
            </Badge>
          ) : null}
          {reserved ? <Badge variant="outline">Not available yet</Badge> : null}
        </button>
        {row.state === 'needs_setup' && row.setupSlug ? <SetupLink slug={row.setupSlug} /> : null}
        {!reserved && canWindow(row) ? (
          many ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={expanded ? `Hide ${row.name} windows` : `Show ${row.name} windows`}
              aria-expanded={expanded}
              data-row-windows
              onClick={() => setExpanded((x) => !x)}
            >
              {expanded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            </Button>
          ) : (
            <Button size="icon-sm" variant="ghost" aria-label={`Open ${row.name} as a window`} data-row-window onClick={() => actions.openWindow(row, windows[0])}>
              <AppWindow aria-hidden />
            </Button>
          )
        ) : null}
        {canPin(row) ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={pinned ? `Unpin ${row.name}` : `Pin ${row.name}`}
            aria-pressed={pinned}
            data-row-pin
            onClick={() => actions.pins.toggle(row.id)}
          >
            {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
          </Button>
        ) : null}
      </div>
      {reserved && row.line ? <p className="m-0 px-2 pb-1.5 ps-[34px] text-cap text-g-muted">{row.line}</p> : null}
      {many && expanded ? (
        <div className="flex flex-col pb-1 ps-[26px]" data-row-window-list>
          {windows.map((w) => (
            <WindowItem key={w.page} row={row} target={w} variant={variant} actions={actions} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function WindowItem({ row, target, variant, actions }: { row: AppRow; target: WindowTarget; variant: AppsListProps['variant']; actions: RowActions }) {
  const spec = React.useMemo(() => (variant === 'drawer' ? specFor(row, target, getWorkspaceId()) : null), [variant, row, target]);
  const drag = useRowDrag(spec, actions.dragStart);
  return (
    <button
      type="button"
      data-window-page={`${row.id}:${target.page}`}
      className={cn('flex items-center gap-2 rounded-nested px-2 py-1 text-start text-cap text-g-ink outline-none hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus', spec && 'touch-none')}
      onClick={() => {
        if (drag.consumeDrag()) return;
        actions.openWindow(row, target);
      }}
      onPointerDown={drag.onPointerDown}
      onPointerMove={drag.onPointerMove}
      onPointerUp={drag.onPointerUp}
      onPointerCancel={drag.onPointerCancel}
    >
      <AppWindow aria-hidden className="size-3.5 text-g-muted" />
      {target.title}
    </button>
  );
}
