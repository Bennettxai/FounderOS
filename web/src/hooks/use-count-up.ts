'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { formatCountable, parseCountable } from '@/lib/format';
import { isReducedMotion } from '@/hooks/use-reduced-motion';

const easeOutQuart = (t: number) => 1 - (1 - t) ** 4;

/**
 * A figure first revealed this soon after mount was already on screen when it
 * mounted (or hydrated) and has been showing its value. Resetting it to 0 would
 * flash value, 0, value, so it keeps its value. Figures that scroll into view
 * later still count up from 0.
 */
const ON_SCREEN_AT_MOUNT_MS = 400;

// the server renders the final figure
const reduced = (): boolean => (typeof window === 'undefined' ? true : isReducedMotion());

/**
 * Count Up (SPEC §8.6), ported from GladOS: a formatted figure ("$631K",
 * "2.29x", "+7%", "1,204") counts from 0 when it scrolls into view and tweens
 * from the old value on change. Text that isn't one plain figure is shown as
 * is. The server renders the final text; reduced motion shows it at once, and
 * so does a figure that was already on screen at mount.
 */
export function useCountUp(final: string, { duration = 750, start = true }: { duration?: number; start?: boolean } = {}): string {
  const [text, setText] = React.useState(final);
  const shown = React.useRef<number | null>(null);
  const mountedAt = React.useRef(0);
  React.useLayoutEffect(() => {
    mountedAt.current = performance.now();
  }, []);
  React.useLayoutEffect(() => {
    const p = parseCountable(final);
    if (!start) {
      // Not counting: always show the real value (a count cut short ends on it).
      if (shown.current !== null) shown.current = p ? p.n : null;
      setText(final);
      return;
    }
    const firstReveal = shown.current === null;
    const from = shown.current ?? 0;
    const onScreenAtMount = firstReveal && performance.now() - mountedAt.current < ON_SCREEN_AT_MOUNT_MS;
    if (!p || reduced() || onScreenAtMount || from === p.n) {
      shown.current = p ? p.n : null;
      setText(final);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / duration);
      const v = from + (p.n - from) * easeOutQuart(t);
      shown.current = v;
      setText(t === 1 ? final : formatCountable(p, v));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    setText(formatCountable(p, from));
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [final, duration, start]);
  return text;
}
