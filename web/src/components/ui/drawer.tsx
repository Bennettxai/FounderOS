'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Drawer as BaseDrawer } from '@base-ui/react/drawer';
import { cn } from '@/lib/utils';

/**
 * Drawer (SPEC §12.19): a bottom sheet that follows the finger, snaps, and
 * springs back or dismisses on release. Float glass with a convex handle.
 */
function Drawer(props: React.ComponentProps<typeof BaseDrawer.Root>) {
  return <BaseDrawer.Root data-slot="drawer" {...props} />;
}

function DrawerTrigger(props: React.ComponentProps<typeof BaseDrawer.Trigger>) {
  return <BaseDrawer.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerClose(props: React.ComponentProps<typeof BaseDrawer.Close>) {
  return <BaseDrawer.Close data-slot="drawer-close" {...props} />;
}

function DrawerContent({ className, children, handle = true, ...props }: React.ComponentProps<typeof BaseDrawer.Popup> & { handle?: boolean }) {
  return (
    <BaseDrawer.Portal>
      <BaseDrawer.Backdrop className="glass-scrim glass-scrim-enter fixed inset-0 z-50 [opacity:calc(1-var(--drawer-swipe-progress,0))]" />
      <BaseDrawer.Viewport className="fixed inset-0 z-50 flex items-end justify-center pointer-events-none">
        <BaseDrawer.Popup
          data-slot="drawer-content"
          data-glass="float"
          className={cn(
            'glass-float pointer-events-auto flex max-h-[calc(100dvh-48px)] w-full max-w-[640px] flex-col rounded-t-card pb-[env(safe-area-inset-bottom)] outline-none',
            '[translate:0_calc(var(--drawer-snap-point-offset,0px)_+_var(--drawer-swipe-movement-y,0px))]',
            'transition-[translate,--gl-edge-a,--gl-rim-a] duration-[calc(var(--dur-overlay)*1.4)] [transition-timing-function:var(--ease-drawer)] data-[swiping]:transition-none',
            'data-[starting-style]:[translate:0_100%] data-[ending-style]:[translate:0_100%] data-[ending-style]:duration-[var(--dur-overlay)]',
            className,
          )}
          {...props}
        >
          {handle ? <DrawerHandle /> : null}
          <BaseDrawer.Content className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</BaseDrawer.Content>
        </BaseDrawer.Popup>
      </BaseDrawer.Viewport>
    </BaseDrawer.Portal>
  );
}

/** The convex grab pill. DrawerContent draws one by default; pass `handle={false}` to place your own. */
function DrawerHandle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="drawer-handle" aria-hidden className={cn('mx-auto mb-1 mt-2.5 h-1.5 w-10 flex-none rounded-pill bg-g-card-2 bg-[image:var(--gl-convex)] shadow-[var(--g-shadow-sm)]', className)} {...props} />;
}

function DrawerHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="drawer-header" className={cn('flex flex-col gap-1 px-6 pb-3 pt-3 text-center sm:text-start', className)} {...props} />;
}

function DrawerFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="drawer-footer" className={cn('mt-auto flex flex-col gap-2 px-6 pb-6 pt-3', className)} {...props} />;
}

function DrawerTitle({ className, ...props }: React.ComponentProps<typeof BaseDrawer.Title>) {
  return <BaseDrawer.Title data-slot="drawer-title" className={cn('m-0 text-[17px] font-medium text-g-ink', className)} {...props} />;
}

function DrawerDescription({ className, ...props }: React.ComponentProps<typeof BaseDrawer.Description>) {
  return <BaseDrawer.Description data-slot="drawer-description" className={cn('m-0 text-cap text-g-muted', className)} {...props} />;
}

export { Drawer, DrawerTrigger, DrawerClose, DrawerContent, DrawerHandle, DrawerHeader, DrawerFooter, DrawerTitle, DrawerDescription };
