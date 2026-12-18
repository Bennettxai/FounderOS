'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { cn } from '@/lib/utils';

function Popover(props: React.ComponentProps<typeof BasePopover.Root>) {
  return <BasePopover.Root data-slot="popover" {...props} />;
}

function PopoverTrigger(props: React.ComponentProps<typeof BasePopover.Trigger>) {
  return <BasePopover.Trigger data-slot="popover-trigger" {...props} />;
}

export type PopoverContentProps = React.ComponentProps<typeof BasePopover.Popup> & {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  arrow?: boolean;
};

/** A floating glass panel: float frost, materialises from its trigger, melts away (SPEC §12.12). */
function PopoverContent({ className, side = 'bottom', align = 'center', sideOffset = 8, arrow = false, children, ...props }: PopoverContentProps) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner side={side} align={align} sideOffset={sideOffset} className="z-[60]">
        <BasePopover.Popup
          data-slot="popover-content"
          data-glass="float"
          className={cn('glass-float glass-enter w-72 max-w-[calc(100vw-32px)] rounded-nested p-4 text-body text-g-ink outline-none', className)}
          {...props}
        >
          {children}
          {arrow ? (
            <BasePopover.Arrow className="data-[side=bottom]:top-[-5px] data-[side=top]:bottom-[-5px] data-[side=left]:right-[-5px] data-[side=right]:left-[-5px]">
              <span className="block size-2.5 rotate-45 bg-[var(--gl-float-face)]" />
            </BasePopover.Arrow>
          ) : null}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}

function PopoverTitle({ className, ...props }: React.ComponentProps<typeof BasePopover.Title>) {
  return <BasePopover.Title data-slot="popover-title" className={cn('m-0 text-card-title font-medium text-g-ink', className)} {...props} />;
}

function PopoverDescription({ className, ...props }: React.ComponentProps<typeof BasePopover.Description>) {
  return <BasePopover.Description data-slot="popover-description" className={cn('m-0 mt-1 text-cap text-g-muted', className)} {...props} />;
}

function PopoverClose(props: React.ComponentProps<typeof BasePopover.Close>) {
  return <BasePopover.Close data-slot="popover-close" {...props} />;
}

export { Popover, PopoverTrigger, PopoverContent, PopoverTitle, PopoverDescription, PopoverClose };
