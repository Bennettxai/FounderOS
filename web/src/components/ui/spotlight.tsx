'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { isReducedMotion } from '@/hooks/use-reduced-motion';
import { Button } from '@/components/ui/button';

export type SpotlightStep = {
  /** A CSS selector or a ref to the element to light. */
  target: string | React.RefObject<HTMLElement | null>;
  title: React.ReactNode;
  body?: React.ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
};

export type SpotlightProps = {
  steps: readonly SpotlightStep[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  step?: number;
  onStepChange?: (step: number) => void;
  /** Called when the reader finishes the last step (not when they skip). */
  onComplete?: () => void;
  padding?: number;
  labels?: { next?: string; back?: string; done?: string; skip?: string };
};

type Rect = { x: number; y: number; w: number; h: number };
const CARD_W = 320;

function resolve(t: SpotlightStep['target'] | undefined): HTMLElement | null {
  if (!t) return null;
  if (typeof t === 'string') return typeof document === 'undefined' ? null : document.querySelector<HTMLElement>(t);
  return t.current;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const reducedMotion = isReducedMotion;

/**
 * The glow ring. Its one-shot sweep is a separate layer that unmounts once it has
 * passed (or never mounts under reduced motion), so no light band rests on the
 * target afterwards.
 */
function SpotlightRing({ rect }: { rect: Rect }) {
  const [sweep, setSweep] = React.useState(() => !reducedMotion());
  React.useEffect(() => {
    if (!sweep) return;
    const t = setTimeout(() => setSweep(false), 2400); // a fallback if animationend never fires
    return () => clearTimeout(t);
  }, [sweep]);
  return (
    <div
      aria-hidden
      data-slot="spotlight-ring"
      className="pointer-events-none absolute rounded-[14px] shadow-[0_0_0_2px_var(--g-accent),0_0_24px_var(--gl-glow)] transition-[left,top,width,height] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    >
      {sweep ? <div className="glass-sweep glass-sweep-once block size-full rounded-[inherit]" onAnimationEnd={() => setSweep(false)} /> : null}
    </div>
  );
}

/**
 * Spotlight (SPEC §14.1.15): a guided tour. A scrim leaf with an SVG mask
 * cut-out around the target (the mask is on the scrim, never on content), a
 * glow ring with a one-shot sweep, and a float-glass step card. A missing
 * target is skipped with a console warning.
 */
export function Spotlight({ steps, open, onOpenChange, step: stepProp, onStepChange, onComplete, padding = 8, labels = {} }: SpotlightProps) {
  const [inner, setInner] = React.useState(0);
  const step = stepProp ?? inner;
  const setStep = (n: number) => {
    if (stepProp == null) setInner(n);
    onStepChange?.(n);
  };
  const [rect, setRect] = React.useState<Rect | null>(null);
  const [vw, setVw] = React.useState({ w: 0, h: 0 });
  const card = React.useRef<HTMLDivElement>(null);
  const returnFocus = React.useRef<HTMLElement | null>(null);
  const uid = React.useId().replace(/:/g, '');
  const dir = React.useRef(1);

  // skip steps whose target is missing, in the direction of travel
  React.useEffect(() => {
    if (!open) return;
    const el = resolve(steps[step]?.target);
    if (el) return;
    console.warn(`[FounderOS Glass] Spotlight: step ${step + 1} target not found, skipping.`);
    const next = step + dir.current;
    if (next < 0 || next >= steps.length) onOpenChange(false);
    else setStep(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step, steps]);

  React.useLayoutEffect(() => {
    if (!open) return;
    const el = resolve(steps[step]?.target);
    if (!el) return;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
    const measure = () => {
      const r = el.getBoundingClientRect();
      setRect({ x: r.left - padding, y: r.top - padding, w: r.width + padding * 2, h: r.height + padding * 2 });
      setVw({ w: window.innerWidth, h: window.innerHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, step, steps, padding]);

  React.useEffect(() => {
    if (open) {
      returnFocus.current = document.activeElement as HTMLElement | null;
      return () => returnFocus.current?.focus?.();
    }
  }, [open]);
  React.useEffect(() => {
    if (open && rect) card.current?.focus();
  }, [open, step, rect == null]); // eslint-disable-line react-hooks/exhaustive-deps
  // the card is a modal dialog: focus that lands outside the tour comes back to it
  const root = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const onFocusIn = (e: FocusEvent) => {
      if (root.current && e.target instanceof Node && !root.current.contains(e.target)) card.current?.focus();
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [open]);

  const s = steps[step];
  if (!open || typeof document === 'undefined' || !s) return null;
  const last = step === steps.length - 1;
  const go = (n: number) => {
    dir.current = n > step ? 1 : -1;
    setStep(n);
  };
  const finish = () => {
    onOpenChange(false);
    onComplete?.();
  };

  // card placement: preferred side, flipped when it doesn't fit, clamped to the viewport
  let pos = { left: 16, top: 16 };
  if (rect) {
    const h = card.current?.offsetHeight ?? 160;
    const fits = { bottom: rect.y + rect.h + 12 + h < vw.h, top: rect.y - 12 - h > 0, right: rect.x + rect.w + 12 + CARD_W < vw.w, left: rect.x - 12 - CARD_W > 0 };
    const order = [s.side ?? 'bottom', 'bottom', 'top', 'right', 'left'] as const;
    const side = order.find((o) => fits[o]) ?? 'bottom';
    const cx = rect.x + rect.w / 2 - CARD_W / 2;
    const cy = rect.y + rect.h / 2 - h / 2;
    pos =
      side === 'bottom' ? { left: cx, top: rect.y + rect.h + 12 } : side === 'top' ? { left: cx, top: rect.y - 12 - h } : side === 'right' ? { left: rect.x + rect.w + 12, top: cy } : { left: rect.x - 12 - CARD_W, top: cy };
    pos = { left: Math.max(12, Math.min(vw.w - CARD_W - 12, pos.left)), top: Math.max(12, Math.min(vw.h - h - 12, pos.top)) };
  }

  return createPortal(
    <div ref={root} data-slot="spotlight" className="fixed inset-0 z-[70]">
      {/* the scrim leaf, masked around the target */}
      <svg aria-hidden className="absolute inset-0 size-full" onClick={() => onOpenChange(false)}>
        <defs>
          <mask id={`${uid}-m`}>
            <rect width="100%" height="100%" fill="white" />
            {rect ? <rect x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx={14} fill="black" className="transition-[x,y,width,height] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]" /> : null}
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="var(--g-scrim)" mask={`url(#${uid}-m)`} className="[animation:gl-fade_var(--dur-overlay)_var(--ease-enter)]" />
      </svg>
      {rect ? <SpotlightRing key={step} rect={rect} /> : null}
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-t`}
        aria-describedby={s.body ? `${uid}-b` : undefined}
        tabIndex={-1}
        data-glass="float"
        onKeyDown={(e) => {
          if (e.key === 'Tab') {
            // trap Tab inside the card while the tour is open
            const f = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
            const first = f[0];
            const lastEl = f[f.length - 1];
            const active = document.activeElement;
            if (!first || !lastEl) e.preventDefault();
            else if (e.shiftKey && (active === first || active === e.currentTarget)) {
              e.preventDefault();
              lastEl.focus();
            } else if (!e.shiftKey && active === lastEl) {
              e.preventDefault();
              first.focus();
            }
            return;
          }
          if (e.key === 'Escape') onOpenChange(false);
          else if ((e.key === 'ArrowRight' || (e.key === 'Enter' && e.target === e.currentTarget)) && !last) go(step + 1);
          else if (e.key === 'Enter' && e.target === e.currentTarget && last) finish();
          else if (e.key === 'ArrowLeft' && step > 0) go(step - 1);
          else return;
          e.preventDefault();
        }}
        // glass-lint-allow focus: the step card is a dialog; focus moves into it like any popup
        className={cn('glass-float glass-enter absolute flex flex-col gap-2 rounded-nested p-4 outline-none transition-[left,top] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]', !rect && 'invisible')}
        style={{ width: CARD_W, left: pos.left, top: pos.top }}
      >
        <div className="flex items-start gap-2">
          <p id={`${uid}-t`} className="m-0 flex-1 text-body text-g-ink">
            {s.title}
          </p>
          <button type="button" aria-label={labels.skip ?? 'End tour'} onClick={() => onOpenChange(false)} className="-me-1 -mt-1 inline-flex size-7 flex-none items-center justify-center rounded-full text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus">
            <X className="size-4" />
          </button>
        </div>
        {s.body ? (
          <p id={`${uid}-b`} className="m-0 text-[13px] text-g-muted">
            {s.body}
          </p>
        ) : null}
        <div className="mt-1 flex items-center gap-2">
          <span className="text-faint tabular-nums text-g-muted" aria-live="polite">
            {step + 1} of {steps.length}
          </span>
          <span className="ms-auto flex gap-1.5">
            {step > 0 ? (
              <Button size="sm" variant="ghost" onClick={() => go(step - 1)}>
                {labels.back ?? 'Back'}
              </Button>
            ) : null}
            <Button size="sm" variant="primary" onClick={() => (last ? finish() : go(step + 1))}>
              {last ? (labels.done ?? 'Done') : (labels.next ?? 'Next')}
            </Button>
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
