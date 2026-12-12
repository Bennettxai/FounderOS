import * as React from 'react';
import { isReducedMotion } from '@/hooks/use-reduced-motion';

/**
 * Reduced motion for the graph canvases, read at once (the first frame must
 * already snap) and kept current. It follows the library's rule (v1.0.0):
 * `data-motion` on <html> decides, so a user's Full wins over the OS setting
 * and a user's Reduced applies without it; only with no attribute does the OS
 * decide.
 */
export function useReducedMotionNow(): boolean {
  const [reduced, setReduced] = React.useState(isReducedMotion);
  React.useEffect(() => {
    const read = () => setReduced(isReducedMotion());
    read();
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    mq?.addEventListener?.('change', read);
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    return () => {
      mq?.removeEventListener?.('change', read);
      obs.disconnect();
    };
  }, []);
  return reduced;
}
