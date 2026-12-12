import { useQueryClient } from '@tanstack/react-query';
import { appsKeys, type ModuleList } from '../api';
import type { SnapshotBodyProps } from '../canvas-bridge';
import { AppIcon } from '../icons';
import { pageOf, pathnameOf } from './paths';
import type { ModuleProps } from './module-window';

/**
 * A module window's Snapshot (P-apps.md §6.4): when C's LOD controller sets
 * the window cold (off screen, zoomed out, too small, minimized), the router
 * unmounts and this cover shows the module icon, the page title and the
 * path. Nothing is captured or faked, there are no timers, and it makes no
 * request (the manifests are already in the Query cache).
 */
export function ModuleWindowCover({ win }: SnapshotBodyProps<ModuleProps>) {
  const qc = useQueryClient();
  const mods = qc.getQueryData<ModuleList>(appsKeys.modules)?.modules ?? [];
  const found = win.ref ? pageOf(mods, win.ref.id) : null;
  const title = found ? `${found.module.name} · ${found.page.title}` : win.title;
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center" data-testid="module-cover" data-module-cover={win.ref?.id ?? ''}>
      <AppIcon id={found?.module.icon ?? ''} aria-hidden className="size-8 text-g-muted" />
      <p className="m-0 text-body font-medium text-g-ink">{title}</p>
      <p className="m-0 max-w-full truncate text-cap text-g-muted">{pathnameOf(win.props.path ?? '')}</p>
    </div>
  );
}
