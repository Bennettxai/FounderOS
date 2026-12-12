'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { PanelLeft } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useIndicator } from '@/hooks/use-indicator';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Sidebar (SPEC §13.29): one glass slab. The current page is a convex face lit
 * by the accent that slides between items (Nav Flip). Collapses to icons (⌘B),
 * becomes a Sheet below 768 px. Collapsing animates width only; the inset page
 * is never transformed (R7).
 */
const STORAGE = 'fos-sidebar';
const STORAGE_WIDTH = 'fos-sidebar-width';
/**
 * The open state is also written to this cookie ('1' or '0'). Read it on the
 * server and pass `defaultOpen` so the first paint is already right:
 * `defaultOpen={cookies().get(SIDEBAR_COOKIE)?.value !== '0'}`.
 */
export const SIDEBAR_COOKIE = STORAGE;

function readStoredOpen(): boolean | null {
  try {
    const v = localStorage.getItem(STORAGE);
    if (v === '1' || v === '0') return v === '1';
  } catch {
    /* storage unavailable */
  }
  const m = typeof document === 'undefined' ? null : document.cookie.match(new RegExp(`(?:^|; )${SIDEBAR_COOKIE}=([01])`));
  return m ? m[1] === '1' : null;
}

function persistOpen(o: boolean) {
  try {
    localStorage.setItem(STORAGE, o ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
  try {
    document.cookie = `${SIDEBAR_COOKIE}=${o ? '1' : '0'}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    /* cookies unavailable */
  }
}

/** True when a key press belongs to a text field (⌘B is Bold there, not the sidebar). */
export function isEditableTarget(t: EventTarget | null): boolean {
  if (!t || typeof (t as Element).closest !== 'function') return false;
  const el = t as HTMLElement;
  if (el.isContentEditable || el.closest('[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]')) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes((el as HTMLInputElement).type);
  return false;
}
/** FounderOS widths: rail 64, default 232, resizable up to 320 (FounderOS 2.0 SPEC §7.2). */
const WIDTH = 232;
const WIDTH_ICON = 64;

type SidebarCtx = {
  open: boolean;
  setOpen: (o: boolean) => void;
  width: number;
  setWidth: (w: number) => void;
  minWidth: number;
  maxWidth: number;
  resizable: boolean;
  openMobile: boolean;
  setOpenMobile: (o: boolean) => void;
  isMobile: boolean;
  toggle: () => void;
  state: 'expanded' | 'collapsed';
};
const Ctx = React.createContext<SidebarCtx | null>(null);

export function useSidebar(): SidebarCtx {
  const c = React.useContext(Ctx);
  if (!c) throw new Error('useSidebar must be used inside <SidebarProvider>');
  return c;
}

function useIsMobile(breakpoint = 768) {
  const [m, setM] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [breakpoint]);
  return m;
}

export type SidebarProviderProps = React.ComponentProps<'div'> & {
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
  shortcut?: string | false;
  /** Expanded width in px (default 232). */
  width?: number;
  /** Collapsed rail width in px (default 64). */
  iconWidth?: number;
  /** Let the rail drag the width between minWidth and maxWidth (persisted). */
  resizable?: boolean;
  minWidth?: number;
  maxWidth?: number;
};

function SidebarProvider({ defaultOpen = true, open: openProp, onOpenChange, shortcut = 'b', width: widthProp = WIDTH, iconWidth = WIDTH_ICON, resizable = false, minWidth = 200, maxWidth = 320, className, style, children, ...props }: SidebarProviderProps) {
  const [width, setWidthState] = React.useState(widthProp);
  // Stored state is applied before the first paint (layout effect, never during render, so SSR
  // stays safe), and width transitions stay off until it has settled: a collapsed sidebar must
  // not animate shut on every load.
  const [settled, setSettled] = React.useState(false);
  React.useLayoutEffect(() => {
    if (!resizable) return;
    let v = 0;
    try {
      v = Number(localStorage.getItem(STORAGE_WIDTH));
    } catch {
      /* storage unavailable */
    }
    if (v) setWidthState(Math.max(minWidth, Math.min(maxWidth, v)));
  }, [resizable, minWidth, maxWidth]);
  const setWidth = React.useCallback(
    (w: number) => {
      const c = Math.round(Math.max(minWidth, Math.min(maxWidth, w)));
      setWidthState(c);
      try {
        localStorage.setItem(STORAGE_WIDTH, String(c));
      } catch {
        /* storage unavailable */
      }
    },
    [minWidth, maxWidth],
  );
  const isMobile = useIsMobile();
  const [openMobile, setOpenMobile] = React.useState(false);
  const [inner, setInner] = React.useState(defaultOpen);
  React.useLayoutEffect(() => {
    const v = readStoredOpen();
    if (v !== null && openProp === undefined) setInner(v);
  }, [openProp]);
  React.useEffect(() => {
    // two frames: the stored state paints once without transitions, then motion comes back
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => setSettled(true));
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  const open = openProp ?? inner;
  const setOpen = React.useCallback(
    (o: boolean) => {
      if (openProp === undefined) setInner(o);
      onOpenChange?.(o);
      persistOpen(o);
    },
    [openProp, onOpenChange],
  );
  const toggle = React.useCallback(() => (isMobile ? setOpenMobile((o) => !o) : setOpen(!open)), [isMobile, open, setOpen]);
  React.useEffect(() => {
    if (!shortcut) return;
    const h = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === shortcut.toLowerCase() && (e.metaKey || e.ctrlKey) && !isEditableTarget(e.target)) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [shortcut, toggle]);
  const value = React.useMemo<SidebarCtx>(
    () => ({ open, setOpen, width, setWidth, minWidth, maxWidth, resizable, openMobile, setOpenMobile, isMobile, toggle, state: open ? 'expanded' : 'collapsed' }),
    [open, setOpen, width, setWidth, minWidth, maxWidth, resizable, openMobile, isMobile, toggle],
  );
  return (
    <Ctx.Provider value={value}>
      <div
        data-slot="sidebar-wrapper"
        data-settling={settled ? undefined : ''}
        style={{ ['--sidebar-width' as string]: `${width}px`, ['--sidebar-width-icon' as string]: `${iconWidth}px`, ...style }}
        className={cn('group/sidebar-wrapper flex min-h-dvh w-full', className)}
        {...props}
      >
        {children}
      </div>
    </Ctx.Provider>
  );
}

export type SidebarProps = React.ComponentProps<'div'> & {
  side?: 'left' | 'right';
  variant?: 'sidebar' | 'floating' | 'inset';
  collapsible?: 'offcanvas' | 'icon' | 'none';
  label?: string;
};

function Sidebar({ side = 'left', variant = 'sidebar', collapsible = 'icon', label = 'Main', className, children, ...props }: SidebarProps) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();
  const inner = (
    <div
      data-slot="sidebar-inner"
      data-glass="chrome"
      className={cn(
        'flex size-full flex-col',
        variant === 'sidebar' ? 'glass-sidebar' : 'glass-float rounded-nested',
      )}
    >
      {children}
    </div>
  );
  if (collapsible === 'none') {
    return (
      <nav aria-label={label} data-slot="sidebar" className={cn('flex h-dvh w-[var(--sidebar-width)] flex-none flex-col', className)} {...props}>
        {inner}
      </nav>
    );
  }
  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        <SheetContent side={side} size={288} showCloseButton={false} className="p-0">
          <SheetTitle className="sr-only">{label}</SheetTitle>
          <nav aria-label={label} data-slot="sidebar" data-mobile="" className="flex h-full flex-col">
            {children}
          </nav>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <div
      data-slot="sidebar"
      data-state={state}
      data-collapsible={state === 'collapsed' ? collapsible : ''}
      data-variant={variant}
      data-side={side}
      className="group peer hidden md:block"
    >
      {/* the gap keeps the page beside the fixed slab; only its width animates */}
      <div
        aria-hidden
        className={cn(
          'relative w-[var(--sidebar-width)] bg-transparent transition-[width] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)] group-data-[settling]/sidebar-wrapper:transition-none',
          'group-data-[collapsible=offcanvas]:w-0 group-data-[collapsible=icon]:w-[var(--sidebar-width-icon)]',
          variant !== 'sidebar' && 'group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+1rem)]',
        )}
      />
      <nav
        aria-label={label}
        // collapsed off-canvas, the slab is off-screen: keep its links out of the tab order too
        inert={state === 'collapsed' && collapsible === 'offcanvas' ? true : undefined}
        className={cn(
          'fixed inset-y-0 z-10 hidden h-dvh w-[var(--sidebar-width)] transition-[left,right,width] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)] group-data-[settling]/sidebar-wrapper:transition-none md:flex',
          side === 'left' ? 'start-0 group-data-[collapsible=offcanvas]:start-[calc(var(--sidebar-width)*-1)]' : 'end-0 group-data-[collapsible=offcanvas]:end-[calc(var(--sidebar-width)*-1)]',
          'group-data-[collapsible=icon]:w-[var(--sidebar-width-icon)]',
          variant !== 'sidebar' && 'p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+1rem)]',
          className,
        )}
        {...props}
      >
        {inner}
      </nav>
    </div>
  );
}

function SidebarTrigger({ className, onClick, label = 'Toggle sidebar', ...props }: React.ComponentProps<'button'> & { label?: string }) {
  const { toggle, state, isMobile, openMobile } = useSidebar();
  return (
    <button
      type="button"
      data-slot="sidebar-trigger"
      aria-label={label}
      aria-expanded={isMobile ? openMobile : state === 'expanded'}
      onClick={(e) => {
        onClick?.(e);
        toggle();
      }}
      className={cn('inline-flex size-8 items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus', className)}
      {...props}
    >
      <PanelLeft className="size-4" />
    </button>
  );
}

/**
 * The edge of the sidebar: click toggles; when the provider is resizable, dragging sets the
 * width. It sits on the inner edge and drags the right way for either side and direction.
 */
function SidebarRail({ className, onClick, ...props }: React.ComponentProps<'button'>) {
  const { toggle, resizable, width, setWidth, state } = useSidebar();
  const drag = React.useRef<{ x: number; w: number; moved: boolean; dir: 1 | -1 } | null>(null);
  const dragged = React.useRef(false);
  return (
    <button
      type="button"
      data-slot="sidebar-rail"
      aria-label={resizable ? 'Drag to resize the sidebar, click to toggle it' : 'Toggle sidebar'}
      tabIndex={-1}
      onPointerDown={(e) => {
        dragged.current = false;
        if (!resizable || state !== 'expanded') return;
        const el = e.currentTarget as HTMLElement;
        el.setPointerCapture(e.pointerId);
        const right = el.closest('[data-slot=sidebar]')?.getAttribute('data-side') === 'right';
        const rtl = getComputedStyle(el).direction === 'rtl';
        // the inner edge grows toward the page: rightward for a start-edge sidebar in LTR
        drag.current = { x: e.clientX, w: width, moved: false, dir: right !== rtl ? -1 : 1 };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const dx = e.clientX - drag.current.x;
        if (Math.abs(dx) > 3) drag.current.moved = true;
        setWidth(drag.current.w + drag.current.dir * dx);
      }}
      onPointerUp={() => {
        dragged.current = drag.current?.moved ?? false;
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onClick={(e) => {
        onClick?.(e);
        // one toggle per click; a drag that moved the edge isn't a click
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        if (!e.defaultPrevented) toggle();
      }}
      className={cn(
        'absolute inset-y-0 -end-2 z-20 hidden w-4 cursor-ew-resize after:absolute after:inset-y-0 after:start-1/2 after:w-px hover:after:bg-[rgba(var(--g-accent-rgb),0.45)] group-data-[side=right]:end-auto group-data-[side=right]:-start-2 md:flex',
        className,
      )}
      {...props}
    />
  );
}

/** The page beside the sidebar. Never transformed. Renders <main> unless told otherwise. */
function SidebarInset({ className, as = 'main', ...props }: React.ComponentProps<'main'> & { as?: 'main' | 'div' }) {
  const Tag = as as React.ElementType;
  return <Tag data-slot="sidebar-inset" className={cn('relative flex min-w-0 flex-1 flex-col', className)} {...props} />;
}

function SidebarHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-header" className={cn('flex flex-col gap-2 p-3', className)} {...props} />;
}

function SidebarFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-footer" className={cn('mt-auto flex flex-col gap-2 p-3', className)} {...props} />;
}

function SidebarSeparator({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-separator" role="separator" className={cn('mx-3 h-px bg-g-line', className)} {...props} />;
}

function SidebarContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-content" className={cn('flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden py-2 group-data-[collapsible=icon]:overflow-hidden', className)} {...props} />;
}

function SidebarGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-group" className={cn('relative flex w-full min-w-0 flex-col px-3', className)} {...props} />;
}

function SidebarGroupLabel({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-group-label"
      className={cn('flex h-7 items-center px-2.5 text-faint uppercase tracking-wider text-g-muted transition-opacity duration-[var(--dur-overlay)] group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:opacity-0', className)}
      {...props}
    />
  );
}

function SidebarGroupAction({ className, ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      data-slot="sidebar-group-action"
      className={cn('absolute end-4 top-1 inline-flex size-5 items-center justify-center rounded-[6px] text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus group-data-[collapsible=icon]:hidden [&_svg]:size-3.5', className)}
      {...props}
    />
  );
}

function SidebarGroupContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sidebar-group-content" className={cn('w-full', className)} {...props} />;
}

/** A menu whose current item's face slides between items (Nav Flip). */
function SidebarMenu({ className, children, ...props }: React.ComponentProps<'ul'>) {
  const ref = useIndicator<HTMLUListElement>(':scope > li > [data-slot=sidebar-menu-button][data-active]', [children]);
  return (
    <ul ref={ref} data-slot="sidebar-menu" className={cn('relative m-0 flex w-full min-w-0 list-none flex-col gap-0.5 p-0', className)} {...props}>
      <li
        aria-hidden
        data-slot="sidebar-menu-indicator"
        className={cn(
          'pointer-events-none absolute start-0 top-0 rounded-input opacity-0 [[data-indicator]>&]:opacity-100',
          'glass-convex glass-current',
          'h-[var(--active-tab-height)] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] translate-y-[var(--active-tab-top)]',
          'transition-[translate,width,height] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]',
        )}
      />
      {children}
    </ul>
  );
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<'li'>) {
  return <li data-slot="sidebar-menu-item" className={cn('group/menu-item relative', className)} {...props} />;
}

export type SidebarMenuButtonProps = React.ComponentProps<'a'> & {
  isActive?: boolean;
  /** Shown as a tooltip when the sidebar is collapsed to icons (or always, with `tooltipAlways`). */
  tooltip?: React.ReactNode;
  /** Show the tooltip in every sidebar state, not only collapsed: for a hint that isn't the label. */
  tooltipAlways?: boolean;
  size?: 'sm' | 'md' | 'lg';
  as?: 'a' | 'button';
};

function SidebarMenuButton({ isActive, tooltip, tooltipAlways, size = 'md', as, className, children, ...props }: SidebarMenuButtonProps) {
  const { state, isMobile } = useSidebar();
  const Tag = (as ?? (props.href ? 'a' : 'button')) as React.ElementType;
  const button = (
    <Tag
      data-slot="sidebar-menu-button"
      data-active={isActive ? '' : undefined}
      aria-current={isActive ? 'page' : undefined}
      type={Tag === 'button' ? 'button' : undefined}
      className={cn(
        'relative z-[1] flex w-full items-center gap-2.5 overflow-hidden rounded-input px-2.5 text-start text-[13px] text-g-muted no-underline outline-none glass-transition',
        'hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink hover:shadow-[inset_0_0_0_1px_var(--gl-row-hover-line)] focus-visible:glass-focus',
        'data-[active]:bg-transparent data-[active]:text-g-ink data-[active]:shadow-none data-[active]:[&_svg]:text-g-accent data-[active]:[&_svg]:[filter:drop-shadow(0_0_4px_var(--gl-glow))]',
        '[&_svg]:size-4 [&_svg]:shrink-0 [&>span:last-child]:truncate group-data-[collapsible=icon]:size-9 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:[&>span]:hidden',
        size === 'sm' ? 'h-7 text-[12.5px]' : size === 'lg' ? 'h-11' : 'h-9',
        className,
      )}
      {...props}
    >
      {children}
    </Tag>
  );
  if (!tooltip || (!tooltipAlways && (state !== 'collapsed' || isMobile))) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent side="right" align="center">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}

function SidebarMenuAction({ className, ...props }: React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      data-slot="sidebar-menu-action"
      className={cn('absolute end-1.5 top-1.5 z-[2] inline-flex size-6 items-center justify-center rounded-[6px] text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus group-data-[collapsible=icon]:hidden [&_svg]:size-3.5', className)}
      {...props}
    />
  );
}

function SidebarMenuBadge({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="sidebar-menu-badge"
      className={cn('pointer-events-none absolute end-2 top-1/2 z-[2] -translate-y-1/2 rounded-pill bg-g-card-2 px-1.5 text-faint tabular-nums text-g-muted shadow-[var(--g-shadow-sm)] group-data-[collapsible=icon]:hidden', className)}
      {...props}
    />
  );
}

function SidebarMenuSub({ className, ...props }: React.ComponentProps<'ul'>) {
  return <ul data-slot="sidebar-menu-sub" className={cn('m-0 ms-4 flex list-none flex-col gap-0.5 border-s border-g-line py-0.5 ps-2.5 group-data-[collapsible=icon]:hidden', className)} {...props} />;
}

function SidebarMenuSubItem(props: React.ComponentProps<'li'>) {
  return <li data-slot="sidebar-menu-sub-item" {...props} />;
}

function SidebarMenuSubButton({ isActive, className, ...props }: React.ComponentProps<'a'> & { isActive?: boolean }) {
  return (
    <a
      data-slot="sidebar-menu-sub-button"
      data-active={isActive ? '' : undefined}
      aria-current={isActive ? 'page' : undefined}
      className={cn(
        'flex h-7 items-center gap-2 rounded-input px-2.5 text-[12.5px] text-g-muted no-underline outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus data-[active]:text-g-ink data-[active]:glass-row-selected',
        className,
      )}
      {...props}
    />
  );
}

function SidebarMenuSkeleton({ className, showIcon = true, ...props }: React.ComponentProps<'div'> & { showIcon?: boolean }) {
  return (
    <div data-slot="sidebar-menu-skeleton" className={cn('flex h-9 items-center gap-2.5 px-2.5', className)} {...props}>
      {showIcon ? <Skeleton shape="input" width={16} height={16} /> : null}
      <Skeleton width="70%" height={10} />
    </div>
  );
}

export {
  SidebarProvider,
  Sidebar,
  SidebarTrigger,
  SidebarRail,
  SidebarInset,
  SidebarHeader,
  SidebarFooter,
  SidebarSeparator,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  SidebarMenuSkeleton,
};
