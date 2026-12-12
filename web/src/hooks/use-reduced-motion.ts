'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';

/**
 * Should motion be skipped right now? `data-motion` on <html> decides when it is
 * set: AppearanceProvider resolves "auto" from the OS and lets a user's explicit
 * "Full" win over it (SPEC §4.3). Without a provider, the OS setting decides.
 */
export function isReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  const attr = document.documentElement.getAttribute('data-motion');
  if (attr === 'reduced') return true;
  if (attr === 'full') return false;
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/** `isReducedMotion()` as state that follows the OS setting and `data-motion`. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const read = () => setReduced(isReducedMotion());
    read();
    mq?.addEventListener('change', read);
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    return () => {
      mq?.removeEventListener('change', read);
      obs.disconnect();
    };
  }, []);
  return reduced;
}
