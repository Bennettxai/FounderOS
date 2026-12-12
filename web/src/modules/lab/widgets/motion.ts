import { useEffect, useState } from 'react';
import { shouldTurn, type MotionFlags } from './model';

const REDUCED = '(prefers-reduced-motion: reduce)';

/**
 * Tracks what pauses a widget (W10-04, W10-26): hover, drag, keyboard focus,
 * offscreen, a hidden tab and reduced motion, on `el` (set it from a callback ref).
 * The network-3d kit item reads `turning` to start and stop its loop, so no
 * frame is drawn and no React render happens while it is paused.
 */
export function useWidgetMotion(el: HTMLElement | null, paused = false): { turning: boolean; flags: MotionFlags } {
  const [flags, setFlags] = useState<MotionFlags>(() => ({
    reduced: typeof matchMedia === 'function' && matchMedia(REDUCED).matches,
    hover: false,
    drag: false,
    focus: false,
    offscreen: false,
    hidden: typeof document !== 'undefined' && document.visibilityState === 'hidden',
  }));
  useEffect(() => {
    if (!el) return;
    const set = (k: keyof MotionFlags, v: boolean) => setFlags((f) => (f[k] === v ? f : { ...f, [k]: v }));
    const on = (type: string, fn: () => void, target: EventTarget = el) => {
      target.addEventListener(type, fn);
      return () => target.removeEventListener(type, fn);
    };
    const offs = [
      on('pointerenter', () => set('hover', true)),
      on('pointerleave', () => {
        set('hover', false);
        set('drag', false);
      }),
      on('pointerdown', () => set('drag', true)),
      on('pointerup', () => set('drag', false), window),
      on('focusin', () => set('focus', true)),
      on('focusout', () => set('focus', !!el.matches(':focus-within'))),
      on('visibilitychange', () => set('hidden', document.visibilityState === 'hidden'), document),
    ];
    const mq = typeof matchMedia === 'function' ? matchMedia(REDUCED) : null;
    const onMq = () => set('reduced', !!mq?.matches);
    mq?.addEventListener('change', onMq);
    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver((es) => set('offscreen', !es.some((e) => e.isIntersecting)));
      io.observe(el);
    }
    return () => {
      offs.forEach((off) => off());
      mq?.removeEventListener('change', onMq);
      io?.disconnect();
    };
  }, [el]);
  const all = { ...flags, paused };
  return { turning: shouldTurn(all), flags: all };
}
