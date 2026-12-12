/** 5×7 dot-matrix glyphs and sizing, ported from GladOS components/g/logic.ts (SPEC §14.1.3). */
export const DOT_GLYPHS: Record<string, readonly string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '-': ['00000', '00000', '00000', '01110', '00000', '00000', '00000'],
  '—': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '00000', '00100'],
  ',': ['00000', '00000', '00000', '00000', '00000', '00100', '01000'],
  $: ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  x: ['00000', '00000', '10001', '01010', '00100', '01010', '10001'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
};

export const DOT_MIN = 3;
export const DOT_MAX = 7;
export const DOTS_MAX_CHARS = 8;

/** The string a dot numeral draws, or null when any character has no glyph (render text instead). */
export function dotText(value: string): string | null {
  const s = value.trim().replace(/[kmb]/g, (c) => c.toUpperCase()).replace(/X/g, 'x');
  if (!s) return null;
  for (const c of s) if (!DOT_GLYPHS[c]) return null;
  return s;
}

export const dotGap = (size: number) => Math.max(2, Math.round(size * 0.55));
export function dotWidth(chars: number, size: number): number {
  if (chars <= 0) return 0;
  const g = dotGap(size);
  return chars * (5 * size + 4 * g) + (chars - 1) * 2 * g;
}
export const dotHeight = (size: number) => 7 * size + 6 * dotGap(size);

export function fitDotSize(chars: number, width: number, max = DOT_MAX): number | null {
  if (!(width > 0) || chars <= 0) return null;
  for (let s = Math.min(DOT_MAX, Math.max(DOT_MIN, Math.floor(max))); s >= DOT_MIN; s--) if (dotWidth(chars, s) <= width) return s;
  return null;
}

// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
