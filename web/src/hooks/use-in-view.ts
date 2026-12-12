'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';

/**
 * True once the element has entered the viewport (once by default). Shared by charts, Arrive and Rim Draw.
 * The default root is the full viewport: a negative bottom margin would never
 * report an element that sits in that band when the page can't scroll further,
 * and charts keep their marks hidden until this turns true.
 */
export function useInView<T extends Element>(options: { once?: boolean; rootMargin?: string; threshold?: number } = {}): [React.RefCallback<T>, boolean] {
  const { once = true, rootMargin = '0px', threshold = 0.1 } = options;
  const [inView, setInView] = React.useState(false);
  const [el, setEl] = React.useState<T | null>(null);
  React.useEffect(() => {
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          if (once) io.disconnect();
        } else if (!once) setInView(false);
      },
      { rootMargin, threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [el, once, rootMargin, threshold]);
  return [setEl, inView];
}
