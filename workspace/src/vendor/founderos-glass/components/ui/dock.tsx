'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';

export type DockProps = React.ComponentProps<'div'> & {
  /** `fixed` sits at the bottom centre of the window; `static` stays in the flow (previews, panels). */
  position?: 'fixed' | 'static';
  /** Slide away while scrolling down, back on scroll up. */
  hideOnScroll?: boolean;
  /** Quick-action buttons beside the main control. */
  actions?: React.ReactNode;
  label?: string;
};

/**
 * Dock (SPEC §14.1.8): a chrome-glass bar for the main prompt and up to four
 * quick actions. The dock is a face, not a page wrapper, so it may slide (R7
 * doesn't apply); it never fades.
 */
function Dock({ position = 'fixed', hideOnScroll, actions, label = 'Dock', className, children, ...props }: DockProps) {
  const [hidden, setHidden] = React.useState(false);
  React.useEffect(() => {
    if (!hideOnScroll) return;
    let last = window.scrollY;
    const on = () => {
      const y = window.scrollY;
      setHidden(y > last && y > 80);
      last = y;
    };
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, [hideOnScroll]);
  // Fixed docks centre in the content column (L-W02-1): the column is the
  // sidebar inset when there is one, so the dock never covers the sidebar.
  const [col, setCol] = React.useState<{ start: number; width: number } | null>(null);
  React.useLayoutEffect(() => {
    if (position !== 'fixed') return;
    const inset = document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]');
    if (!inset) return;
    const update = () => {
      const r = inset.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const rtl = getComputedStyle(inset).direction === 'rtl';
      const next = { start: Math.round(rtl ? vw - r.right : r.left), width: Math.round(r.width) };
      setCol((c) => (c && c.start === next.start && c.width === next.width ? c : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(inset);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [position]);
  const colStyle = col
    ? ({ ['--dock-col-start' as string]: `${col.start}px`, ['--dock-col-width' as string]: `${col.width}px` } as React.CSSProperties)
    : undefined;
  return (
    <div
      data-slot="dock"
      data-glass="chrome"
      role="region"
      aria-label={label}
      data-hidden={hidden ? '' : undefined}
      className={cn(
        'glass-chrome glass-arrive z-30 flex w-[min(720px,calc(var(--dock-col-width,100vw)-32px))] items-end gap-2 rounded-[26px] p-1.5',
        'bg-[var(--gl-layer)]/40 shadow-[0_0_0_1px_var(--gl-groove),0_16px_36px_-14px_var(--gl-drop),inset_0_0_0_1px_var(--gl-highlight),inset_0_-1px_0_var(--gl-sweep-light)]',
        // hidden slides it down; it comes back while anything inside it has focus (no invisible tab stops)
        'transition-[translate] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)] [&[data-hidden]:not(:focus-within)]:translate-y-[calc(100%+24px)]',
        // centred in the column by its start offset, not a translate, so the Arrive rise (which animates translate) doesn't shift it sideways
        position === 'fixed' &&
          'fixed end-auto bottom-[max(16px,env(safe-area-inset-bottom))] start-[calc(var(--dock-col-start,0px)+(var(--dock-col-width,100%)-min(720px,calc(var(--dock-col-width,100%)-32px)))/2)]',
        className,
      )}
      {...props}
      style={colStyle ? { ...colStyle, ...props.style } : props.style}
    >
      <div className="min-w-0 flex-1 [&_[data-slot=ask]>div:first-child]:[--gl-edge-a:0%] [&_[data-slot=ask]>div:first-child]:bg-transparent">{children}</div>
      {actions ? <div className="flex flex-none items-center gap-1 pb-1.5 pe-1">{actions}</div> : null}
    </div>
  );
}

export type DockTab = {
  id: string;
  label: string;
  icon: React.ElementType;
  /** A link target; without one the item is a button that calls onSelect. */
  href?: string;
  /** A count badge (pending approvals). 0 or undefined shows none. */
  badge?: number;
  /** The raised centre action (Capture): a convex accent disc lifted above the bar. */
  primary?: boolean;
};

export type DockTabBarProps = Omit<React.ComponentProps<'nav'>, 'onSelect'> & {
  items: DockTab[];
  activeId?: string;
  onSelect?: (id: string, href?: string) => void;
  label?: string;
  /** `fixed` sits on the bottom edge above the safe area; `static` stays in the flow (previews). */
  position?: 'fixed' | 'static';
};

/**
 * DockTabBar (L-W14-1): the phone's bottom bar. Up to five items, every target at least 44 × 44, a raised centre
 * action, count badges, and padding for env(safe-area-inset-bottom). Chrome glass: it frosts what scrolls under it.
 */
function DockTabBar({ items, activeId, onSelect, label = 'Main', position = 'fixed', className, style, ...props }: DockTabBarProps) {
  return (
    <nav
      data-slot="dock-tab-bar"
      data-glass="chrome"
      aria-label={label}
      className={cn(
        'glass-chrome z-30 w-full shadow-[0_-1px_0_var(--gl-groove),inset_0_1px_0_var(--gl-highlight)]',
        position === 'fixed' ? 'fixed inset-x-0 bottom-0' : 'relative',
        className,
      )}
      {...props}
      style={{ paddingBottom: 'max(6px, env(safe-area-inset-bottom))', ...style }}
    >
      <ul className="m-0 mx-auto flex max-w-[520px] list-none items-end justify-around gap-1 px-2 pt-1.5">
        {items.map((it) => {
          const Icon = it.icon;
          const active = it.id === activeId;
          const badge = it.badge ? (
            <span aria-hidden data-slot="dock-tab-badge" className="absolute -end-1 -top-0.5 min-w-4 rounded-pill bg-g-accent px-1 text-center text-[10px] font-medium leading-4 tabular-nums text-g-ink-inverse shadow-[0_0_8px_-2px_var(--gl-glow)]">
              {it.badge > 99 ? '99+' : it.badge}
            </span>
          ) : null;
          const inner = it.primary ? (
            <>
              <span aria-hidden className="glass-convex relative -mt-5 flex size-12 items-center justify-center rounded-full bg-g-accent text-g-ink-inverse shadow-[0_8px_20px_-8px_var(--gl-glow),0_0_0_4px_var(--g-bg)] [&_svg]:size-5">
                <Icon />
                {badge}
              </span>
              <span className="text-[10.5px] leading-none">
                {it.label}
                {it.badge ? <span className="sr-only">, {it.badge}</span> : null}
              </span>
            </>
          ) : (
            <>
              <span aria-hidden className={cn('relative flex size-6 items-center justify-center [&_svg]:size-5', active && 'text-g-accent [filter:drop-shadow(0_0_4px_var(--gl-glow))]')}>
                <Icon />
                {badge}
              </span>
              <span className="text-[10.5px] leading-none">
                {it.label}
                {it.badge ? <span className="sr-only">, {it.badge}</span> : null}
              </span>
            </>
          );
          const cls = cn(
            'relative flex min-h-11 min-w-11 flex-col items-center justify-end gap-1 rounded-input px-2 pb-1 no-underline outline-none glass-transition focus-visible:glass-focus',
            active ? 'text-g-ink' : 'text-g-muted hover:text-g-ink',
          );
          return (
            <li key={it.id} className="flex flex-1 justify-center">
              {it.href ? (
                <a
                  href={it.href}
                  aria-current={active ? 'page' : undefined}
                  data-primary={it.primary ? '' : undefined}
                  className={cls}
                  onClick={(e) => {
                    if (!onSelect || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    onSelect(it.id, it.href);
                  }}
                >
                  {inner}
                </a>
              ) : (
                <button type="button" aria-current={active ? 'page' : undefined} data-primary={it.primary ? '' : undefined} className={cls} onClick={() => onSelect?.(it.id)}>
                  {inner}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export { Dock, DockTabBar };
