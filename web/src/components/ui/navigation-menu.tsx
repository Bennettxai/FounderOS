'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { NavigationMenu as BaseNav } from '@base-ui/react/navigation-menu';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Navigation Menu (SPEC §13.23): a chrome-glass list whose panels open in one
 * float-glass viewport. The viewport tweens its size between panels on the
 * spring; panels slide toward the direction you moved.
 */
function NavigationMenu({ className, children, ...props }: React.ComponentProps<typeof BaseNav.Root>) {
  return (
    <BaseNav.Root data-slot="navigation-menu" className={cn('relative', className)} {...props}>
      {children}
      <BaseNav.Portal>
        <BaseNav.Positioner sideOffset={8} className="z-[60] h-[var(--positioner-height)] w-[var(--positioner-width)] max-w-[var(--available-width)] transition-[top,left,right,bottom] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]">
          <BaseNav.Popup
            data-slot="navigation-menu-viewport"
            data-glass="float"
            className="glass-float glass-enter relative h-[var(--popup-height)] w-[var(--popup-width)] overflow-hidden rounded-nested transition-[width,height,--gl-frost,--gl-edge-a,--gl-rim-a,--gl-low-a,--gl-pool-a,scale,translate] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]"
          >
            <BaseNav.Viewport className="relative size-full overflow-hidden" />
          </BaseNav.Popup>
        </BaseNav.Positioner>
      </BaseNav.Portal>
    </BaseNav.Root>
  );
}

function NavigationMenuList({ className, ...props }: React.ComponentProps<typeof BaseNav.List>) {
  return <BaseNav.List data-slot="navigation-menu-list" className={cn('glass-chrome m-0 flex list-none items-center gap-0.5 rounded-pill p-1 shadow-[0_0_0_1px_var(--gl-groove),inset_0_0_0_1px_var(--gl-highlight)]', className)} {...props} />;
}

function NavigationMenuItem(props: React.ComponentProps<typeof BaseNav.Item>) {
  return <BaseNav.Item data-slot="navigation-menu-item" {...props} />;
}

const TRIGGER = 'inline-flex h-8 items-center gap-1 rounded-pill px-3.5 text-[13px] text-g-muted no-underline outline-none glass-transition hover:text-g-ink focus-visible:glass-focus';

function NavigationMenuTrigger({ className, children, ...props }: React.ComponentProps<typeof BaseNav.Trigger>) {
  return (
    <BaseNav.Trigger data-slot="navigation-menu-trigger" className={cn(TRIGGER, 'data-[popup-open]:glass-convex data-[popup-open]:glass-current data-[popup-open]:text-g-ink', className)} {...props}>
      {children}
      <BaseNav.Icon className="transition-[rotate] duration-[var(--dur-overlay)] data-[popup-open]:rotate-180">
        <ChevronDown className="size-3.5" />
      </BaseNav.Icon>
    </BaseNav.Trigger>
  );
}

function NavigationMenuContent({ className, ...props }: React.ComponentProps<typeof BaseNav.Content>) {
  return (
    <BaseNav.Content
      data-slot="navigation-menu-content"
      className={cn(
        'w-[min(560px,calc(100vw-32px))] p-3 transition-[opacity,translate] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]',
        'data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 data-[starting-style]:data-[activation-direction=left]:-translate-x-3 data-[starting-style]:data-[activation-direction=right]:translate-x-3 data-[ending-style]:data-[activation-direction=left]:translate-x-3 data-[ending-style]:data-[activation-direction=right]:-translate-x-3',
        className,
      )}
      {...props}
    />
  );
}

function NavigationMenuLink({ className, ...props }: React.ComponentProps<typeof BaseNav.Link>) {
  return <BaseNav.Link data-slot="navigation-menu-link" className={cn('block rounded-input p-3 text-start no-underline outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus', className)} {...props} />;
}

/** A plain top-level link in the list (no panel). */
function NavigationMenuTopLink({ className, ...props }: React.ComponentProps<typeof BaseNav.Link>) {
  return <BaseNav.Link data-slot="navigation-menu-top-link" className={cn(TRIGGER, 'data-[active]:text-g-ink', className)} {...props} />;
}

export { NavigationMenu, NavigationMenuList, NavigationMenuItem, NavigationMenuTrigger, NavigationMenuContent, NavigationMenuLink, NavigationMenuTopLink };
