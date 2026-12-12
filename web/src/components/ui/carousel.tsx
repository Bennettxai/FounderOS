'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useReducedMotion } from '@/hooks/use-reduced-motion';

type Ctx = {
  scroller: React.RefObject<HTMLDivElement | null>;
  /** The current snap position (0-based). */
  index: number;
  /** Slides. */
  count: number;
  /** Snap positions: one per slide, fewer when several slides show at once. */
  stops: number;
  canPrev: boolean;
  canNext: boolean;
  go: (i: number) => void;
  orientation: 'horizontal' | 'vertical';
};
const CarouselCtx = React.createContext<Ctx | null>(null);
const useCarousel = () => {
  const c = React.useContext(CarouselCtx);
  if (!c) throw new Error('Carousel parts must be inside <Carousel>');
  return c;
};

type Geometry = { stops: number[]; pos: number; max: number; rtl: boolean };

/**
 * Where the scroller can rest: each slide's start, clamped to the scroll range
 * and deduplicated, so four slides per view give one stop per reachable start.
 */
function measure(el: HTMLElement, horizontal: boolean): Geometry {
  const rtl = horizontal && getComputedStyle(el).direction === 'rtl';
  const max = Math.max(0, horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight);
  const pos = Math.abs(horizontal ? el.scrollLeft : el.scrollTop);
  const box = el.getBoundingClientRect();
  const stops: number[] = [];
  for (const it of el.querySelectorAll<HTMLElement>(':scope > [data-slot="carousel-item"]')) {
    const r = it.getBoundingClientRect();
    const start = horizontal ? (rtl ? box.right - r.right : r.left - box.left - el.clientLeft) : r.top - box.top - el.clientTop;
    const stop = Math.round(Math.min(max, Math.max(0, start + pos)));
    if (!stops.some((s) => Math.abs(s - stop) <= 1)) stops.push(stop);
  }
  return { stops, pos, max, rtl };
}

function nearest(stops: number[], pos: number) {
  let best = 0;
  stops.forEach((s, i) => {
    if (Math.abs(s - pos) < Math.abs(stops[best] - pos)) best = i;
  });
  return best;
}

/**
 * Carousel (SPEC §13.27): native scroll-snap plus a small hook; no Embla.
 * Autoplay is off by default, pauses on hover and focus, and never runs under
 * reduced motion (the OS setting or `data-motion="reduced"`).
 */
function Carousel({ className, orientation = 'horizontal', loop = false, autoplay, label = 'Carousel', children, ...props }: React.ComponentProps<'section'> & { orientation?: 'horizontal' | 'vertical'; loop?: boolean; autoplay?: number; label?: string }) {
  const scroller = React.useRef<HTMLDivElement | null>(null);
  const reduced = useReducedMotion();
  const horizontal = orientation === 'horizontal';
  const [state, setState] = React.useState({ index: 0, count: 0, stops: 0, atStart: true, atEnd: true, rtl: false });
  const [paused, setPaused] = React.useState(false);

  const sync = React.useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const g = measure(el, horizontal);
    const count = el.querySelectorAll(':scope > [data-slot="carousel-item"]').length;
    const next = { index: nearest(g.stops, g.pos), count, stops: g.stops.length, atStart: g.pos <= 1, atEnd: g.pos >= g.max - 1, rtl: g.rtl };
    setState((s) => (Object.keys(next) as (keyof typeof next)[]).every((k) => s[k] === next[k]) ? s : next);
  }, [horizontal]);

  const go = React.useCallback(
    (i: number) => {
      const el = scroller.current;
      if (!el) return;
      const { stops, rtl } = measure(el, horizontal);
      if (!stops.length) return;
      const n = loop ? (i + stops.length) % stops.length : Math.max(0, Math.min(stops.length - 1, i));
      const to = rtl ? -stops[n] : stops[n];
      // scroll the track only: scrollIntoView would also scroll the page to it
      el.scrollTo({ [horizontal ? 'left' : 'top']: to, behavior: reduced ? 'auto' : 'smooth' });
    },
    [horizontal, loop, reduced],
  );

  React.useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    sync();
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(sync);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onScroll);
    ro?.observe(el);
    const mo = new MutationObserver(onScroll);
    mo.observe(el, { childList: true });
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
      mo.disconnect();
    };
  }, [sync]);

  const { index, stops } = state;
  React.useEffect(() => {
    if (!autoplay || paused || reduced || stops < 2) return;
    const t = window.setInterval(() => go(index + 1 >= stops ? 0 : index + 1), autoplay);
    return () => window.clearInterval(t);
  }, [autoplay, paused, reduced, go, index, stops]);

  const forward = horizontal ? (state.rtl ? 'ArrowLeft' : 'ArrowRight') : 'ArrowDown';
  const back = horizontal ? (state.rtl ? 'ArrowRight' : 'ArrowLeft') : 'ArrowUp';

  return (
    <CarouselCtx.Provider value={{ scroller, index, count: state.count, stops, canPrev: loop ? stops > 1 : !state.atStart, canNext: loop ? stops > 1 : !state.atEnd, go, orientation }}>
      <section
        data-slot="carousel"
        aria-roledescription="carousel"
        aria-label={label}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocusCapture={() => setPaused(true)}
        onBlurCapture={() => setPaused(false)}
        onKeyDown={(e) => {
          if (e.key === forward) (e.preventDefault(), go(index + 1));
          if (e.key === back) (e.preventDefault(), go(index - 1));
        }}
        className={cn('relative', className)}
        {...props}
      >
        {children}
      </section>
    </CarouselCtx.Provider>
  );
}

function CarouselContent({ className, ...props }: React.ComponentProps<'div'>) {
  const { scroller, orientation } = useCarousel();
  return (
    <div
      ref={scroller}
      data-slot="carousel-content"
      tabIndex={0}
      className={cn(
        'flex snap-mandatory gap-3 overscroll-contain scroll-smooth rounded-[inherit] outline-none focus-visible:glass-focus [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        orientation === 'horizontal' ? 'snap-x overflow-x-auto' : 'snap-y flex-col overflow-y-auto',
        className,
      )}
      {...props}
    />
  );
}

function CarouselItem({ className, ...props }: React.ComponentProps<'div'>) {
  const { count } = useCarousel();
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [label, setLabel] = React.useState<string>();
  React.useEffect(() => {
    const el = ref.current;
    if (!el?.parentElement) return;
    const i = [...el.parentElement.children].indexOf(el);
    setLabel(`${i + 1} of ${count}`);
  }, [count]);
  return <div ref={ref} data-slot="carousel-item" role="group" aria-roledescription="slide" aria-label={label} className={cn('min-w-0 shrink-0 grow-0 basis-full snap-start', className)} {...props} />;
}

const NAV = 'glass-convex inline-flex size-8 items-center justify-center rounded-full bg-g-card-2 text-g-ink outline-none glass-transition hover:glass-hl focus-visible:glass-focus disabled:opacity-40';

function CarouselPrevious({ className, label = 'Previous slide', ...props }: React.ComponentProps<'button'> & { label?: string }) {
  const { canPrev, go, index } = useCarousel();
  return (
    <button type="button" data-slot="carousel-previous" aria-label={label} disabled={!canPrev} onClick={() => go(index - 1)} className={cn(NAV, className)} {...props}>
      <ChevronLeft className="size-4 rtl:-scale-x-100" />
    </button>
  );
}

function CarouselNext({ className, label = 'Next slide', ...props }: React.ComponentProps<'button'> & { label?: string }) {
  const { canNext, go, index } = useCarousel();
  return (
    <button type="button" data-slot="carousel-next" aria-label={label} disabled={!canNext} onClick={() => go(index + 1)} className={cn(NAV, className)} {...props}>
      <ChevronRight className="size-4 rtl:-scale-x-100" />
    </button>
  );
}

/** Sunk dots, one per snap position; the current one glows. Each dot is a 24 px target (WCAG 2.5.8). */
function CarouselDots({ className }: { className?: string }) {
  const { stops, index, go } = useCarousel();
  return (
    <div data-slot="carousel-dots" className={cn('flex items-center justify-center', className)}>
      {Array.from({ length: stops }, (_, i) => (
        <button
          key={i}
          type="button"
          aria-label={`Go to slide ${i + 1}`}
          aria-current={i === index || undefined}
          onClick={() => go(i)}
          className="inline-flex size-6 items-center justify-center rounded-full outline-none focus-visible:glass-focus"
        >
          <span
            aria-hidden
            className={cn('size-2 rounded-full glass-transition', i === index ? 'bg-g-accent shadow-[0_0_6px_var(--gl-glow)]' : 'bg-g-well shadow-[inset_0_1px_2px_var(--gl-shade)]')}
          />
        </button>
      ))}
    </div>
  );
}

export { Carousel, CarouselContent, CarouselItem, CarouselPrevious, CarouselNext, CarouselDots };
