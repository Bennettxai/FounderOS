'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

/**
 * Page (SPEC §14.1.1): the page frame. Each direct child of PageBody rises in
 * reading order, capped so long pages never drag. Never transformed or faded
 * (R7): the fixed ground stays put. Only the children there at the first mount
 * rise (L-W03-5): one that mounts later (a keyed swap, loaded content replacing
 * a skeleton) just appears, unless `arrive="always"`.
 */
type Layout = 'stack' | 'three-col' | 'split';

/** `layout` sets the PageBody grid for bodies that don't set their own; `maxWidth` replaces the 1400 px cap. */
function Page({ className, layout = 'stack', maxWidth, style, ...props }: React.ComponentProps<'div'> & { layout?: Layout; maxWidth?: number | string }) {
  return (
    <div
      data-slot="page"
      data-layout={layout}
      className={cn('mx-auto flex w-full max-w-[1400px] flex-col gap-8 px-6 py-8 md:px-10 md:py-10', className)}
      style={maxWidth != null ? { maxWidth, ...style } : style}
      {...props}
    />
  );
}

/** The page's title block. A div, not <header>: outside <main> a header is a second banner landmark. */
function PageHeader({ className, title, caption, actions, breadcrumb, eyebrow, ...props }: Omit<React.ComponentProps<'div'>, 'title'> & { title: React.ReactNode; caption?: React.ReactNode; actions?: React.ReactNode; breadcrumb?: React.ReactNode; eyebrow?: React.ReactNode }) {
  return (
    <div data-slot="page-header" className={cn('flex flex-col gap-3', className)} {...props}>
      {breadcrumb}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          {eyebrow ? <p className="m-0 text-cap text-g-muted">{eyebrow}</p> : null}
          <h1 className="m-0 text-title font-light leading-[1.1] tracking-[-0.015em] text-g-ink">{title}</h1>
          {caption ? <p className="m-0 mt-2 text-body text-g-muted">{caption}</p> : null}
        </div>
        {actions ? <div className="flex flex-none flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}

/** How long the first arrivals take: the rise plus the stagger cap, read from the tokens. */
function arrivalMs(el: HTMLElement | null): number {
  const cs = el ? getComputedStyle(el) : null;
  const t = (name: string, fallback: number) => {
    const m = (cs?.getPropertyValue(name) ?? '').trim().match(/^(-?\d*\.?\d+)(ms|s)$/i);
    return m ? parseFloat(m[1]) * (m[2].toLowerCase() === 's' ? 1000 : 1) : fallback;
  };
  return t('--dur-page', 560) + t('--stagger-cap', 300) + 50;
}

function PageBody({
  className,
  children,
  layout,
  arrive = 'once',
  ...props
}: React.ComponentProps<'div'> & {
  layout?: Layout;
  /** `once` (default): only the children present at the first mount rise. `always`: every child rises whenever it mounts. */
  arrive?: 'once' | 'always';
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [settled, setSettled] = React.useState(false);
  React.useEffect(() => {
    if (arrive === 'always') return;
    const t = window.setTimeout(() => setSettled(true), arrivalMs(ref.current));
    return () => window.clearTimeout(t);
  }, [arrive]);
  const rises = arrive === 'always' || !settled;
  return (
    <div
      ref={ref}
      data-slot="page-body"
      data-layout={layout}
      className={cn(
        'grid gap-6',
        layout === 'three-col' && 'lg:grid-cols-3',
        layout === 'split' && 'lg:grid-cols-[minmax(0,1fr)_360px]',
        // no layout of its own: follow the Page's (CSS only)
        !layout && '[[data-slot=page][data-layout=three-col]>&]:lg:grid-cols-3 [[data-slot=page][data-layout=split]>&]:lg:grid-cols-[minmax(0,1fr)_360px]',
        className,
      )}
      {...props}
    >
      {/* always mapped, so settling never changes a child's key (a remount) */}
      {React.Children.map(children, (child, i) =>
        React.isValidElement<{ className?: string; style?: React.CSSProperties }>(child)
          ? React.cloneElement(child, {
              className: cn(rises && 'glass-arrive', child.props.className),
              style: { ...child.props.style, ['--i' as string]: i },
            })
          : child,
      )}
    </div>
  );
}

function PageAside({ className, ...props }: React.ComponentProps<'aside'>) {
  return <aside data-slot="page-aside" className={cn('flex flex-col gap-6', className)} {...props} />;
}

export { Page, PageHeader, PageBody, PageAside };
