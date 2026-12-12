'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { cn } from '@/lib/utils';

type Variant = 'pill' | 'line' | 'title';
const Ctx = React.createContext<Variant>('pill');
/** With syncParam, triggers register their values so a stale URL value can be told apart from a real tab. */
const ValuesCtx = React.createContext<Set<unknown> | null>(null);

export type TabsProps = React.ComponentProps<typeof BaseTabs.Root> & {
  variant?: Variant;
  /** Keep the selected tab in this URL search param. onValueChange is still called. */
  syncParam?: string;
};

/** The registered tab value whose string form is `param`, if any. */
export function matchTabValue(param: string | null, values: Iterable<unknown>): { value: unknown } | null {
  if (param == null) return null;
  for (const v of values) if (String(v) === param) return { value: v };
  return null;
}

/** Tabs (SPEC §12.11): the active tab is lit; the indicator slides (Nav Flip). */
function Tabs({ className, variant = 'pill', syncParam, value, defaultValue, onValueChange, ...props }: TabsProps) {
  // With syncParam the URL is read after mount (the server can't see it, so reading it during
  // render would break hydration) and only applied when it names a real tab; a stale param
  // leaves the default panel showing. Base UI's own default for defaultValue is 0.
  const synced = Boolean(syncParam) && value === undefined;
  const [inner, setInner] = React.useState<unknown>(defaultValue === undefined ? 0 : defaultValue);
  const values = React.useMemo(() => (syncParam ? new Set<unknown>() : null), [syncParam]);
  React.useEffect(() => {
    if (!syncParam || !values) return;
    const hit = matchTabValue(new URLSearchParams(window.location.search).get(syncParam), values);
    if (hit && value === undefined) setInner(hit.value);
    // only on mount (and when the param name changes): later changes come from the tabs themselves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncParam, values]);
  return (
    <Ctx.Provider value={variant}>
      <ValuesCtx.Provider value={values}>
        <BaseTabs.Root
          data-slot="tabs"
          data-variant={variant}
          value={synced ? inner : value}
          defaultValue={synced || value !== undefined ? undefined : defaultValue}
          onValueChange={(v, d) => {
            if (synced) setInner(v);
            if (syncParam && typeof window !== 'undefined') {
              const url = new URL(window.location.href);
              url.searchParams.set(syncParam, String(v));
              window.history.replaceState(window.history.state, '', url);
            }
            onValueChange?.(v, d);
          }}
          className={cn('flex flex-col gap-4 data-[orientation=vertical]:flex-row', className)}
          {...props}
        />
      </ValuesCtx.Provider>
    </Ctx.Provider>
  );
}

/**
 * Arrow keys move focus and select (activateOnFocus, default true, SPEC §12.11); pass false for manual activation.
 * `overflow="scroll"` (L-W02-2): when the triggers don't fit, the list scrolls sideways inside its own box with
 * edge fades, keeps the active trigger in view, and never widens its parent.
 */
function TabsList({
  className,
  children,
  activateOnFocus = true,
  overflow = 'visible',
  ...props
}: React.ComponentProps<typeof BaseTabs.List> & { overflow?: 'visible' | 'scroll' }) {
  const variant = React.useContext(Ctx);
  const list = (
    <BaseTabs.List
      data-slot="tabs-list"
      activateOnFocus={activateOnFocus}
      className={cn(
        'relative inline-flex w-fit items-center',
        overflow === 'scroll' && 'w-max flex-none',
        variant === 'pill' && 'glass-track gap-0.5 rounded-pill p-[3px]',
        variant === 'line' && 'gap-1 shadow-[inset_0_-1px_0_var(--g-line)] data-[orientation=vertical]:shadow-[inset_1px_0_0_var(--g-line)]',
        variant === 'title' && 'gap-6',
        'data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch',
        className,
      )}
      {...props}
    >
      {children}
      {variant !== 'title' ? (
        <BaseTabs.Indicator
          data-slot="tabs-indicator"
          className={cn(
            'pointer-events-none absolute start-0 top-0 z-0 transition-[translate,width,height] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]',
            'w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)]',
            variant === 'pill' &&
              'h-[var(--active-tab-height)] translate-y-[var(--active-tab-top)] rounded-pill bg-g-card-2 bg-[image:var(--gl-convex)] shadow-[var(--g-shadow-sm),inset_0_0_0_1px_rgba(var(--g-accent-rgb),0.45),0_0_16px_-6px_var(--gl-glow)]',
            variant === 'line' && 'top-auto bottom-0 h-0.5 rounded-pill bg-g-accent shadow-[0_0_10px_var(--gl-glow)]',
            // vertical line tabs: the bar stands on the start edge and slides down
            variant === 'line' && 'data-[orientation=vertical]:top-0 data-[orientation=vertical]:bottom-auto data-[orientation=vertical]:h-[var(--active-tab-height)] data-[orientation=vertical]:w-0.5 data-[orientation=vertical]:translate-x-0 data-[orientation=vertical]:translate-y-[var(--active-tab-top)]',
          )}
        />
      ) : null}
    </BaseTabs.List>
  );
  return overflow === 'scroll' ? <TabsScroller>{list}</TabsScroller> : list;
}

/** The scroll box for `overflow="scroll"`: no scrollbar, fades on the edges that hide tabs, the active tab kept in view. */
function TabsScroller({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [edges, setEdges] = React.useState({ start: false, end: false });
  const measure = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const x = Math.abs(el.scrollLeft); // negative in RTL
    const next = { start: x > 1, end: max - x > 1 };
    setEdges((e) => (e.start === next.start && e.end === next.end ? e : next));
  }, []);
  const reveal = React.useCallback((smooth: boolean) => {
    const el = ref.current;
    const tab = el?.querySelector<HTMLElement>('[data-slot="tabs-trigger"][data-active]');
    if (!el || !tab) return;
    const box = el.getBoundingClientRect();
    const r = tab.getBoundingClientRect();
    const pad = 16;
    const dx = r.left < box.left + pad ? r.left - box.left - pad : r.right > box.right - pad ? r.right - box.right + pad : 0;
    if (dx) el.scrollBy({ left: dx, behavior: smooth ? 'smooth' : 'auto' });
  }, []);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    reveal(false);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    // the active tab changes through Base UI's data-active attribute
    const mo = new MutationObserver(() => reveal(true));
    mo.observe(el, { subtree: true, attributeFilter: ['data-active'] });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [measure, reveal]);
  return (
    <div
      ref={ref}
      data-slot="tabs-scroll"
      data-fade-start={edges.start ? '' : undefined}
      data-fade-end={edges.end ? '' : undefined}
      onScroll={measure}
      className={cn(
        'flex min-w-0 max-w-full overflow-x-auto overscroll-x-contain p-px [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        '[--fade-s:0px] [--fade-e:0px] data-[fade-start]:[--fade-s:24px] data-[fade-end]:[--fade-e:24px]',
        '[mask-image:linear-gradient(to_right,transparent,#000_var(--fade-s),#000_calc(100%-var(--fade-e)),transparent)] rtl:[mask-image:linear-gradient(to_left,transparent,#000_var(--fade-s),#000_calc(100%-var(--fade-e)),transparent)]',
      )}
    >
      {children}
    </div>
  );
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof BaseTabs.Tab>) {
  const variant = React.useContext(Ctx);
  const values = React.useContext(ValuesCtx);
  const tabValue = props.value;
  React.useLayoutEffect(() => {
    if (!values || tabValue === undefined) return;
    values.add(tabValue);
    return () => {
      values.delete(tabValue);
    };
  }, [values, tabValue]);
  return (
    <BaseTabs.Tab
      data-slot="tabs-trigger"
      className={cn(
        'relative z-[1] inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap font-[inherit] outline-none glass-transition focus-visible:glass-focus',
        'text-g-muted hover:text-g-ink aria-selected:text-g-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 [&_svg]:size-3.5',
        variant === 'pill' && 'h-8 rounded-pill px-3.5 text-[12.5px]',
        variant === 'line' && 'h-9 px-3 text-[13px]',
        variant === 'title' && 'p-0 text-title font-light tracking-[-0.015em] aria-selected:[text-shadow:0_0_18px_var(--gl-glow)]',
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof BaseTabs.Panel>) {
  return (
    <BaseTabs.Panel
      data-slot="tabs-content"
      className={cn('min-w-0 flex-1 outline-none focus-visible:glass-focus [animation:gl-rise-sm_var(--dur-overlay)_var(--ease-enter)]', className)}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent };
