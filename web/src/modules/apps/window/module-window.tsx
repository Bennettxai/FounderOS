import * as React from 'react';
import { createMemoryHistory, RouterProvider, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { createAppRouter } from '@/app/router';
import { appsKeys, useModules, type ModuleList } from '../api';
import { setWindowProps, type LiveBodyProps } from '../canvas-bridge';
import { openOrFocus } from '../open';
import { WindowEnvProvider } from './environment';
import { elsewhere, inModule, isWorkPath, pageOf, startPathFor } from './paths';

/**
 * A module page as a canvas window (P-apps.md §6), mounted in the same
 * document (§6.1). Each window has its own router over a memory history at
 * props.path, sharing the route tree, the lazy chunks and the Query cache.
 * The root renders only the outlet inside it (__root.tsx). A throw shows
 * "This window stopped" with Reload, and every other window keeps running.
 * The router is created in a transition, so opening a window never makes a
 * long task during canvas interaction (SPEC §3.4).
 */

export type ModuleProps = { path: string };

/** props.path is written 500 ms after the last navigation inside the window (§6.3). */
export const PATH_SYNC_MS = 500;

export function WindowStopped({ onReload }: { onReload: () => void }) {
  return (
    <Empty data-testid="window-stopped">
      <EmptyHeader>
        <EmptyTitle>This window stopped</EmptyTitle>
        <EmptyDescription>Something on this page failed. Reload it; other windows keep running.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" variant="outline" onClick={onReload}>
          <RotateCw aria-hidden /> Reload
        </Button>
      </EmptyContent>
    </Empty>
  );
}

type BoundaryProps = { onReload: () => void; children: React.ReactNode };

/** One per window: a throw outside the router's own boundaries stops only this window. */
export class WindowBoundary extends React.Component<BoundaryProps, { error: unknown }> {
  override state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error('Unknown error') };
  }
  override componentDidCatch(error: unknown) {
    console.error('FounderOS: a module window stopped', error);
  }
  override render() {
    if (this.state.error !== null) {
      return (
        <WindowStopped
          onReload={() => {
            this.setState({ error: null });
            this.props.onReload();
          }}
        />
      );
    }
    return this.props.children;
  }
}

function WindowSkeleton() {
  return (
    <div className="flex flex-col gap-3 p-4" data-testid="window-skeleton" aria-busy>
      <Skeleton className="h-8 w-1/3" />
      <Skeleton className="h-24" />
      <Skeleton className="h-24" />
    </div>
  );
}

/** The window names no module page this build has, or its router was sent to Work. */
function NoPage() {
  return (
    <Empty data-testid="window-no-page">
      <EmptyHeader>
        <EmptyTitle>Nothing to show here</EmptyTitle>
        <EmptyDescription>This window doesn't point at a page of its app. Close it and open the app again from Apps.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** What the window's router does on a route error: the window's own stop card. */
function RouteStopped({ reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <WindowStopped
      onReload={() => {
        void router.invalidate();
        reset();
      }}
    />
  );
}

export type ModuleWindowLiveProps = LiveBodyProps<ModuleProps> & {
  /** Tests: write props (else C's setWindowProps). */
  onPath?: (path: string) => void;
  /** Tests: open an out-of-module path (else a window or the page). */
  onElsewhere?: (path: string) => void;
};

/** The `module` kind's Live body (C §3.9 registerRenderer). */
export function ModuleWindowLive({ win, active, onPath, onElsewhere }: ModuleWindowLiveProps) {
  const qc = useQueryClient();
  const page = useRouterSafe();
  const [generation, setGeneration] = React.useState(0);
  const [router, setRouter] = React.useState<ReturnType<typeof createAppRouter> | null>(null);
  const startPath = React.useRef(win.props.path);
  const [current, setCurrent] = React.useState(win.props.path);
  const [nowhere, setNowhere] = React.useState(false);
  const refId = win.ref?.id ?? '';
  const loaded = !!useModules().data;

  // Build the window's router in a transition; a Reload builds a fresh one at the last path.
  React.useEffect(() => {
    const modules = () => qc.getQueryData<ModuleList>(appsKeys.modules)?.modules ?? [];
    if (!loaded) return;
    // B5: a window with no path (or `/`, or /work) starts on its module page's own route. `/` would redirect to
    // the landing, /work, and draw the canvas inside the window.
    const begin = startPathFor(modules(), refId, startPath.current);
    setNowhere(begin === null);
    if (begin === null) return;
    startPath.current = begin;
    setCurrent(begin);
    let live = true;
    const history = createMemoryHistory({ initialEntries: [begin] });
    // A link outside the window's module opens that page elsewhere (§6.3).
    const unblock = history.block({
      blockerFn: ({ nextLocation }) => {
        const mods = modules();
        const own = pageOf(mods, refId)?.module;
        const next = `${nextLocation.pathname}${nextLocation.search}${nextLocation.hash}`;
        if (!own || inModule(own, next)) return false;
        if (onElsewhere) onElsewhere(next);
        else {
          const to = elsewhere(mods, next);
          const open =
            to.kind === 'window'
              ? openOrFocus({ kind: 'module', ref: { type: 'module_page', id: `${to.module.id}:${to.page}` }, props: { path: to.path }, title: to.title, size: to.size })
              : Promise.resolve<'no_canvas'>('no_canvas');
          void open.then((r) => {
            if (r === 'no_canvas' || r === 'failed') void page?.navigate({ href: next });
          });
        }
        return true;
      },
    });
    React.startTransition(() => {
      if (!live) return;
      const r = createAppRouter(qc, { history });
      r.update({ ...r.options, defaultErrorComponent: RouteStopped });
      // Work never renders inside a module window, whatever sends the window's router there (a redirect too).
      r.subscribe('onBeforeNavigate', ({ toLocation }) => {
        if (isWorkPath(toLocation.pathname)) setNowhere(true);
      });
      setRouter(r);
    });
    return () => {
      live = false;
      unblock();
      setRouter(null);
    };
    // A new router per window and per Reload; the path is read from the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, generation, refId, loaded]);

  // props.path follows navigation inside the module, 500 ms after the last change.
  React.useEffect(() => {
    if (!router) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsub = router.subscribe('onResolved', ({ toLocation }) => {
      const path = toLocation.href;
      startPath.current = path;
      setCurrent(path);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (path === win.props.path) return;
        if (onPath) onPath(path);
        else setWindowProps(win.id, { path });
      }, PATH_SYNC_MS);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [router, win.id, win.props.path, onPath]);

  const env = React.useMemo(() => ({ windowId: win.id, focused: active, readOnly: false }), [win.id, active]);
  return (
    <WindowEnvProvider value={env}>
      <div className="fos-module-window flex h-full min-h-0 w-full flex-col overflow-auto" data-module-window={refId} data-window-id={win.id} data-window-path={current}>
        <WindowBoundary onReload={() => setGeneration((g) => g + 1)}>
          {nowhere ? (
            <NoPage />
          ) : (
            <React.Suspense fallback={<WindowSkeleton />}>{router ? <RouterProvider router={router} /> : <WindowSkeleton />}</React.Suspense>
          )}
        </WindowBoundary>
      </div>
    </WindowEnvProvider>
  );
}

/** The page's router, when the window renders inside one (C's Work page); null in isolation. */
function useRouterSafe() {
  try {
    // useRouter warns outside a router; the canvas always renders inside the app's.
    return useRouter({ warn: false });
  } catch {
    return null;
  }
}
