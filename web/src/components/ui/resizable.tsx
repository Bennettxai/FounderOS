'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { cn } from '@/lib/utils';

/** Resizable (SPEC §13.28): panels split by a groove; the grip lights while dragging. */
function ResizablePanelGroup({ className, ...props }: React.ComponentProps<typeof PanelGroup>) {
  return <PanelGroup data-slot="resizable-panel-group" className={cn('flex size-full data-[panel-group-direction=vertical]:flex-col', className)} {...props} />;
}

function ResizablePanel(props: React.ComponentProps<typeof Panel>) {
  return <Panel data-slot="resizable-panel" {...props} />;
}

function ResizableHandle({ withHandle, className, ...props }: React.ComponentProps<typeof PanelResizeHandle> & { withHandle?: boolean }) {
  return (
    <PanelResizeHandle
      data-slot="resizable-handle"
      className={cn(
        'group/handle relative flex w-px items-center justify-center bg-g-line outline-none',
        'after:absolute after:inset-y-0 after:-inset-x-1.5 data-[resize-handle-state=drag]:bg-[rgba(var(--g-accent-rgb),0.6)] data-[resize-handle-state=drag]:shadow-[0_0_10px_var(--gl-glow)] data-[resize-handle-state=hover]:bg-[rgba(var(--g-accent-rgb),0.35)] focus-visible:glass-focus',
        'data-[panel-group-direction=vertical]:h-px data-[panel-group-direction=vertical]:w-full data-[panel-group-direction=vertical]:after:inset-x-0 data-[panel-group-direction=vertical]:after:-inset-y-1.5',
        className,
      )}
      {...props}
    >
      {withHandle ? (
        <span className="z-[1] flex h-7 w-2 items-center justify-center rounded-pill bg-g-card-2 bg-[image:var(--gl-convex)] shadow-[var(--g-shadow-sm)] group-data-[panel-group-direction=vertical]/handle:h-2 group-data-[panel-group-direction=vertical]/handle:w-7" />
      ) : null}
    </PanelResizeHandle>
  );
}

export { ResizablePanelGroup, ResizablePanel, ResizableHandle };
