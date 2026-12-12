'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { cn } from '@/lib/utils';

/** GladOS's tooltip delay. */
export const TOOLTIP_DELAY_MS = 120;

/** Put one at the app root so tooltips share their delay (moving between triggers is instant). */
function TooltipProvider({ delay = TOOLTIP_DELAY_MS, ...props }: React.ComponentProps<typeof BaseTooltip.Provider>) {
  return <BaseTooltip.Provider delay={delay} {...props} />;
}

function Tooltip(props: React.ComponentProps<typeof BaseTooltip.Root>) {
  return <BaseTooltip.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger(props: React.ComponentProps<typeof BaseTooltip.Trigger>) {
  return <BaseTooltip.Trigger data-slot="tooltip-trigger" {...props} />;
}

export type TooltipContentProps = React.ComponentProps<typeof BaseTooltip.Popup> & {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  arrow?: boolean;
};

/** A solid raised face (small pop-ups over text are never frosted); it rises 6px toward its trigger. */
function TooltipContent({ className, side = 'top', align = 'center', sideOffset = 8, arrow = false, children, ...props }: TooltipContentProps) {
  return (
    <BaseTooltip.Portal>
      <BaseTooltip.Positioner side={side} align={align} sideOffset={sideOffset} className="z-[70]">
        <BaseTooltip.Popup
          data-slot="tooltip-content"
          data-glass="layer"
          className={cn('glass-layer-2 glass-tip-enter max-w-xs rounded-[10px] px-2.5 py-1.5 text-[12px] leading-snug text-g-ink', className)}
          {...props}
        >
          {children}
          {arrow ? (
            <BaseTooltip.Arrow className="data-[side=bottom]:top-[-5px] data-[side=top]:bottom-[-5px] data-[side=left]:right-[-5px] data-[side=right]:left-[-5px]">
              <span className="block size-2.5 rotate-45 bg-g-layer-2" />
            </BaseTooltip.Arrow>
          ) : null}
        </BaseTooltip.Popup>
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  );
}

export { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent };
