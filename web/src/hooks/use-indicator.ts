'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';

/**
 * Nav Flip (SPEC §8.5): measures the active item inside a container and writes
 * the same CSS variables Base UI's Tabs.Indicator uses, so one indicator rule
 * serves tabs, segmented controls, pill navs and the sidebar:
 *   --active-tab-left, --active-tab-top, --active-tab-width, --active-tab-height
 * Measures once per change (and on resize); never in a loop.
 */
export function useIndicator<C extends HTMLElement>(
  /** A selector for the active item inside the container, e.g. `[aria-current="page"]`. */
  activeSelector: string,
  /** Anything that changes which item is active. */
  deps: React.DependencyList = [],
): React.RefObject<C | null> {
  const ref = React.useRef<C | null>(null);
  React.useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const measure = () => {
      const el = root.querySelector<HTMLElement>(activeSelector);
      if (!el) {
        root.style.setProperty('--active-tab-width', '0px');
        root.removeAttribute('data-indicator');
        return;
      }
      const r = root.getBoundingClientRect();
      const a = el.getBoundingClientRect();
      root.style.setProperty('--active-tab-left', `${a.left - r.left + root.scrollLeft}px`);
      root.style.setProperty('--active-tab-top', `${a.top - r.top + root.scrollTop}px`);
      root.style.setProperty('--active-tab-width', `${a.width}px`);
      root.style.setProperty('--active-tab-height', `${a.height}px`);
      root.setAttribute('data-indicator', '');
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSelector, ...deps]);
  return ref;
}
