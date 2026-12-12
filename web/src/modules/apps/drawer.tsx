import * as React from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useAppsSync } from './sync';
import { AppsList } from './apps-list';

/**
 * The Apps drawer (P-apps.md §3), the "drop down" in Brody's brief. C's rail
 * owns the Apps entry and the open state, and renders this. A kit Sheet on
 * the left, non-modal (no scrim, no focus trap) so the canvas stays live and
 * a row can be dragged onto it, 360 px wide from the rail's right edge.
 * Esc, the Apps entry again, or a click on the canvas closes it.
 *
 * Until the kit's Sheet takes an inset (library request L-P-1), the offset
 * is `--rail-width` (C's rail sets it) on inset-inline-start.
 */
export const DRAWER_WIDTH = 360;

/**
 * Register P's renderers and widget bodies with C's canvas (register.ts)
 * once the shell mounts the drawer. A dynamic import keeps the module
 * window's router (and so the route tree) out of the shell's import graph.
 */
export function useRegisterApps(): void {
  React.useEffect(() => {
    void import('./register').then((m) => m.registerApps());
  }, []);
}

export function AppsDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  useAppsSync();
  useRegisterApps();
  const close = React.useCallback(() => onOpenChange(false), [onOpenChange]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal={false}>
      <SheetContent
        side="left"
        size={DRAWER_WIDTH}
        scrim={false}
        showCloseButton={false}
        initialFocus={false}
        data-testid="apps-drawer"
        className="start-[var(--rail-width,0px)] top-[var(--topbar-height,0px)] h-auto bottom-0 data-[ending-style]:pointer-events-none"
      >
        <SheetHeader className="pb-3">
          <SheetTitle>Apps</SheetTitle>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">
          <AppsList variant="drawer" onDone={close} autoFocus />
        </div>
      </SheetContent>
    </Sheet>
  );
}
