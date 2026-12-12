/**
 * Frame helpers for the graph engine (M07 §3.2.8, §3.2.9): rafThrottle
 * coalesces many calls into one per animation frame; reduced motion follows
 * `data-motion` on <html>, then the media query (the library's rule).
 */
import { isReducedMotion } from '@/hooks/use-reduced-motion';

export function rafThrottle<A extends unknown[]>(fn: (...args: A) => void): ((...args: A) => void) & { cancel: () => void } {
  let id: number | null = null;
  let last: A | null = null;
  const run = () => {
    id = null;
    const a = last;
    last = null;
    if (a) fn(...a);
  };
  const throttled = (...args: A) => {
    last = args;
    if (id === null) id = requestAnimationFrame(run);
  };
  throttled.cancel = () => {
    if (id !== null) cancelAnimationFrame(id);
    id = null;
    last = null;
  };
  return throttled;
}

/** Skip motion now? The library's rule: `data-motion` on <html> first (a user's Full beats the OS), then the OS. */
export function prefersReducedMotion(): boolean {
  return isReducedMotion();
}
