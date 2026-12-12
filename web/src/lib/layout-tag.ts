import * as React from 'react';

/**
 * Tags an element a kit component draws with a W16 layout region id
 * (`data-layout`), for a region the kit has no prop for (the Styles grid and
 * its first card inside `MediaLibrary`). The kit is never edited (run rule 5),
 * so the screen sets the attribute on the kit's own element after each render.
 *
 * - The first element under `ref` matching `selector` carries `id`; any other
 *   element under `ref` that carried it before loses it, so exactly one does.
 * - React leaves attributes it doesn't own alone, so a kit re-render keeps the
 *   tag; a new element (the list reloading) is tagged on the owner's next render.
 */
export function useLayoutTag(ref: React.RefObject<HTMLElement | null>, selector: string, id: string): void {
  React.useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const el = root.querySelector(selector);
    for (const old of Array.from(root.querySelectorAll(`[data-layout="${id}"]`))) if (old !== el) old.removeAttribute('data-layout');
    if (el && el.getAttribute('data-layout') !== id) el.setAttribute('data-layout', id);
  });
}
