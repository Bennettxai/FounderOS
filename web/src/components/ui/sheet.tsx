'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { ArrowLeft, X } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Sheet (SPEC §12.18): a side panel on the drawer spring. Modal by default
 * (scrim, focus trap); `modal={false}` on Sheet docks it without a scrim.
 * SheetPanel (D20) is the in-flow variant: a right column that narrows the
 * page instead of covering it.
 */
function Sheet(props: React.ComponentProps<typeof BaseDialog.Root>) {
  return <BaseDialog.Root data-slot="sheet" {...props} />;
}

function SheetTrigger(props: React.ComponentProps<typeof BaseDialog.Trigger>) {
  return <BaseDialog.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose(props: React.ComponentProps<typeof BaseDialog.Close>) {
  return <BaseDialog.Close data-slot="sheet-close" {...props} />;
}

type Side = 'top' | 'right' | 'bottom' | 'left';
const SIDE: Record<Side, string> = {
  right: 'inset-y-0 end-0 h-full rounded-s-nested',
  left: 'inset-y-0 start-0 h-full rounded-e-nested',
  top: 'inset-x-0 top-0 w-full rounded-b-nested',
  bottom: 'inset-x-0 bottom-0 w-full rounded-t-nested',
};

export type SheetContentProps = React.ComponentProps<typeof BaseDialog.Popup> & {
  side?: Side;
  /** Width (left/right) or height (top/bottom), in px. */
  size?: number;
  showCloseButton?: boolean;
  closeLabel?: string;
  /** Render the scrim. Turn it off for a non-modal Sheet (pair with modal={false} on Sheet). */
  scrim?: boolean;
};

function SheetContent({ className, side = 'right', size, showCloseButton = true, closeLabel = 'Close', scrim = true, style, children, ...props }: SheetContentProps) {
  const horizontal = side === 'left' || side === 'right';
  return (
    <BaseDialog.Portal>
      {scrim ? <BaseDialog.Backdrop className="glass-scrim glass-scrim-enter fixed inset-0 z-50" /> : null}
      <BaseDialog.Popup
        data-slot="sheet-content"
        data-glass="float"
        data-side={side}
        className={cn('glass-float glass-slide fixed z-50 flex flex-col text-body text-g-ink outline-none', SIDE[side], horizontal ? 'max-w-[calc(100vw-24px)]' : 'max-h-[calc(100dvh-24px)]', className)}
        style={{ ...(horizontal ? { width: size ?? 420 } : { height: size ?? 360 }), ...style }}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <BaseDialog.Close
            aria-label={closeLabel}
            className="absolute end-4 top-4 inline-flex size-7 items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus"
          >
            <X className="size-4" />
          </BaseDialog.Close>
        ) : null}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-header" className={cn('flex flex-col gap-1 px-6 pb-4 pe-14 pt-6', className)} {...props} />;
}

function SheetBody({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-body" className={cn('min-h-0 flex-1 overflow-y-auto px-6 pb-6', className)} {...props} />;
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-footer" className={cn('mt-auto flex gap-2 px-6 py-4 shadow-[inset_0_1px_0_var(--g-line)]', className)} {...props} />;
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof BaseDialog.Title>) {
  return <BaseDialog.Title data-slot="sheet-title" className={cn('m-0 text-[17px] font-medium text-g-ink', className)} {...props} />;
}

function SheetDescription({ className, ...props }: React.ComponentProps<typeof BaseDialog.Description>) {
  return <BaseDialog.Description data-slot="sheet-description" className={cn('m-0 text-cap text-g-muted', className)} {...props} />;
}

/** Back navigation for stacked panels (GladOS GDrawer onBack). */
function SheetBack({ className, children = 'Back', ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      data-slot="sheet-back"
      className={cn('-ms-1 mb-1 inline-flex w-fit items-center gap-1 rounded-pill px-1.5 py-0.5 text-cap text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus', className)}
      {...props}
    >
      <ArrowLeft className="size-3.5" />
      {children}
    </button>
  );
}

const PANEL_SIZE = { sm: 360, md: 480, lg: 640 } as const;

export type SheetPanelProps = Omit<React.ComponentProps<'aside'>, 'title'> & {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Preset widths 360 / 480 / 640, or a number in px (the start width when resizable). */
  size?: keyof typeof PANEL_SIZE | number;
  side?: 'right' | 'left';
  title?: React.ReactNode;
  closeLabel?: string;
  /** Drag the inner edge (or use the arrow keys on it) to resize between minSize and maxSize. */
  resizable?: boolean;
  minSize?: number;
  maxSize?: number;
  /** Called with the new width after a resize, to persist it. */
  onSizeChange?: (px: number) => void;
};

/**
 * The docked side panel (D20): in the page flow, so it narrows the content
 * beside it instead of covering it. Width animates on the drawer spring; the
 * inner edge resizes it (300 to 760 px by default). Escape closes it while
 * focus is inside. Place it as a sibling of the main content in a flex row.
 */
function SheetPanel({
  open,
  onOpenChange,
  size = 'md',
  side = 'right',
  title,
  closeLabel = 'Close panel',
  resizable,
  minSize = 300,
  maxSize = 760,
  onSizeChange,
  className,
  children,
  onKeyDown,
  onFocus,
  ref: refProp,
  ...props
}: SheetPanelProps) {
  const start = typeof size === 'number' ? size : PANEL_SIZE[size];
  // Closing makes the panel inert; if focus was inside, hand it back to where it came from
  // (otherwise the browser drops it on <body>).
  const panel = React.useRef<HTMLElement | null>(null);
  const setPanel = React.useCallback(
    (el: HTMLElement | null) => {
      panel.current = el;
      if (typeof refProp === 'function') return refProp(el);
      if (refProp) refProp.current = el;
    },
    [refProp],
  );
  const returnTo = React.useRef<HTMLElement | null>(null);
  const restoreFocus = React.useCallback(() => {
    const t = returnTo.current;
    if (t && t.isConnected && panel.current?.contains(document.activeElement)) t.focus();
  }, []);
  const close = () => {
    restoreFocus();
    onOpenChange?.(false);
  };
  React.useLayoutEffect(() => {
    if (!open) restoreFocus();
  }, [open, restoreFocus]);
  const [width, setWidth] = React.useState(start);
  const [dragging, setDragging] = React.useState(false);
  React.useEffect(() => setWidth(start), [start]);
  const clamp = (w: number) => Math.round(Math.max(minSize, Math.min(maxSize, w)));
  const drag = React.useRef<{ x: number; w: number } | null>(null);
  return (
    <aside
      data-slot="sheet-panel"
      data-glass="chrome"
      data-state={open ? 'open' : 'closed'}
      data-resizing={dragging ? '' : undefined}
      ref={setPanel}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      onFocus={(e) => {
        onFocus?.(e);
        const from = e.relatedTarget as HTMLElement | null;
        if (from && !e.currentTarget.contains(from)) returnTo.current = from;
      }}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.key === 'Escape' && open && !e.defaultPrevented) close();
      }}
      className={cn(
        'glass-chrome relative sticky top-0 flex h-dvh shrink-0 flex-col overflow-hidden transition-[width] duration-[calc(var(--dur-overlay)*1.4)] [transition-timing-function:var(--ease-drawer)] data-[resizing]:transition-none',
        side === 'right' ? 'order-last shadow-[inset_1px_0_0_var(--gl-highlight),-1px_0_0_var(--gl-groove)]' : 'order-first shadow-[inset_-1px_0_0_var(--gl-highlight),1px_0_0_var(--gl-groove)]',
        className,
      )}
      style={{ width: open ? width : 0 }}
      {...props}
    >
      {resizable && open ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panel"
          aria-valuemin={minSize}
          aria-valuemax={maxSize}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={(e) => {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, w: width };
            setDragging(true);
          }}
          onPointerMove={(e) => {
            if (!drag.current) return;
            const dx = e.clientX - drag.current.x;
            setWidth(clamp(drag.current.w + (side === 'right' ? -dx : dx)));
          }}
          onPointerUp={() => {
            if (!drag.current) return;
            drag.current = null;
            setDragging(false);
            onSizeChange?.(width);
          }}
          onPointerCancel={() => {
            drag.current = null;
            setDragging(false);
          }}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 64 : 16;
            const grow = side === 'right' ? 'ArrowLeft' : 'ArrowRight';
            const shrink = side === 'right' ? 'ArrowRight' : 'ArrowLeft';
            if (e.key !== grow && e.key !== shrink) return;
            e.preventDefault();
            const w = clamp(width + (e.key === grow ? step : -step));
            setWidth(w);
            onSizeChange?.(w);
          }}
          className={cn(
            'group/edge absolute inset-y-0 z-10 w-2 cursor-ew-resize touch-none outline-none focus-visible:glass-focus',
            side === 'right' ? '-start-1' : '-end-1',
          )}
        >
          <span aria-hidden className="absolute inset-y-0 start-1/2 w-px bg-transparent transition-colors group-hover/edge:bg-[rgba(var(--g-accent-rgb),0.45)] group-data-[resizing]:bg-[rgba(var(--g-accent-rgb),0.7)]" />
        </div>
      ) : null}
      <div className="flex h-full flex-col" style={{ width }}>
        {title || onOpenChange ? (
          <div className="flex items-center justify-between gap-3 px-5 py-4 shadow-[inset_0_-1px_0_var(--g-line)]">
            <div className="min-w-0 truncate text-card-title font-medium text-g-ink">{title}</div>
            {onOpenChange ? (
              <button
                type="button"
                aria-label={closeLabel}
                onClick={close}
                className="inline-flex size-7 flex-none items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </aside>
  );
}

export { Sheet, SheetTrigger, SheetClose, SheetContent, SheetHeader, SheetBody, SheetFooter, SheetTitle, SheetDescription, SheetBack, SheetPanel };
