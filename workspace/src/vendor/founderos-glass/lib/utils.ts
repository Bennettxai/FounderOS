import { clsx, type ClassValue } from 'clsx';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge doesn't know the glass utilities or the theme's named scales.
 * Without the `theme` entries it reads `text-cap` as a colour and drops it next
 * to `text-g-muted`; keep these lists in step with `@theme` in glass-base.css
 * (tests/utils.test.ts checks that they match).
 */
export const GLASS_TEXT_SIZES = ['display', 'title', 'section', 'card-title', 'body', 'cap', 'faint'];
export const GLASS_RADII = ['card', 'nested', 'well', 'input', 'pill'];

const twMerge = extendTailwindMerge<'glass-face'>({
  extend: {
    theme: { text: GLASS_TEXT_SIZES, radius: GLASS_RADII },
    classGroups: {
      'glass-face': ['glass-face', 'glass-float', 'glass-layer', 'glass-layer-2', 'glass-chrome', 'glass-sidebar', 'glass-well', 'glass-sunk', 'glass-track'],
    },
  },
});

/** Merge class names, letting later Tailwind classes win (shadcn's `cn`). */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
