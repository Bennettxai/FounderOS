/**
 * The engine's 16-entry palette (W06-04, W06-27). Every entry is a token:
 * the `--kg-*` graph tokens (aliases of kit tokens in src/styles/fos.css) and
 * one tint per department slot, which follows the department's
 * `colour_token` when it names a chart token and `--kg-dept-N` otherwise.
 * The engine reads it once per ground or accent change (observeTokens),
 * never per frame.
 */

export const PAL = {
  ink: 0,
  muted: 1,
  edge: 2,
  accent: 3,
  synapse: 4,
  ground: 5,
  skill: 6,
  warn: 7,
  /** Department slots 0..7 sit at 8..15. */
  dept: 8,
} as const;
export const PALETTE_SIZE = 16;

/** Tokens for entries 0..7. */
export const BASE_TOKENS = ['--kg-ink', '--kg-muted', '--kg-edge', '--kg-accent', '--kg-synapse', '--kg-ground', '--kg-skill', '--kg-person'] as const;

/** The token for department slot i (0..7): its colour_token when that is a chart token, else --kg-dept-(i+1). */
export function deptToken(slot: number, colourToken: string | null | undefined): string {
  const t = (colourToken ?? '').trim();
  if (/^chart-[1-8]$/.test(t)) return `--${t}`;
  return `--kg-dept-${(slot % 8) + 1}`;
}

/** Every palette entry's token, in order. */
export function paletteTokens(deptColours: readonly (string | null | undefined)[] = []): string[] {
  const out: string[] = [...BASE_TOKENS];
  for (let i = 0; i < 8; i++) out.push(deptToken(i, deptColours[i]));
  return out;
}

export type Rgba = [number, number, number, number];
export type Palette = {
  /** Straight (not premultiplied) RGBA in 0..1, 4 floats per entry. */
  rgba: Float32Array;
  /** The computed CSS colour of each entry, for the Canvas 2D fallback. */
  css: string[];
  tokens: string[];
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Parse a computed CSS colour: #hex, the rgb and rgba functions, or color(srgb r g b / a). */
export function parseColour(input: string): Rgba | null {
  const s = input.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(s);
  if (hex) {
    const h = hex[1];
    const ex = h.length <= 4 ? [...h].map((c) => c + c).join('') : h;
    if (ex.length !== 6 && ex.length !== 8) return null;
    const v = (k: number) => parseInt(ex.slice(k, k + 2), 16) / 255;
    return [v(0), v(2), v(4), ex.length === 8 ? v(6) : 1];
  }
  const fn = /^(rgba?|color)\s*\(\s*([^)]*)\)$/.exec(s);
  if (!fn) return null;
  let body = fn[2].trim();
  let alpha = 1;
  if (fn[1] === 'color') {
    if (!body.startsWith('srgb')) return null;
    body = body.slice(4).trim();
  }
  const slash = body.split('/');
  if (slash.length === 2) {
    alpha = parseComponent(slash[1].trim(), 1);
    body = slash[0].trim();
  }
  const parts = body.split(/[\s,]+/).filter(Boolean);
  if (parts.length === 4 && fn[1] !== 'color') alpha = parseComponent(parts.pop()!, 1);
  if (parts.length !== 3) return null;
  const scale = fn[1] === 'color' ? 1 : 255;
  const rgb = parts.map((p) => parseComponent(p, scale));
  if ([...rgb, alpha].some((x) => !Number.isFinite(x))) return null;
  return [clamp01(rgb[0]), clamp01(rgb[1]), clamp01(rgb[2]), clamp01(alpha)];
}

function parseComponent(p: string, scale: number): number {
  if (p === 'none') return 0;
  if (p.endsWith('%')) return Number(p.slice(0, -1)) / 100;
  return Number(p) / scale;
}

/**
 * Resolve tokens to colours through one probe element (it handles var()
 * chains and color-mix), in one style read per token.
 */
export function readPalette(deptColours: readonly (string | null | undefined)[] = [], root: HTMLElement = document.documentElement): Palette {
  const tokens = paletteTokens(deptColours);
  const probe = document.createElement('span');
  probe.style.display = 'none';
  root.appendChild(probe);
  const rgba = new Float32Array(PALETTE_SIZE * 4);
  const css: string[] = [];
  try {
    tokens.forEach((t, i) => {
      probe.style.color = `var(${t})`;
      const computed = getComputedStyle(probe).color;
      const c = parseColour(computed) ?? [0.5, 0.5, 0.5, 1];
      rgba.set(c, i * 4);
      css.push(computed);
    });
  } finally {
    probe.remove();
  }
  return { rgba, css, tokens };
}

/** A palette from colour strings (tests, Node). */
export function paletteFrom(colours: readonly string[]): Palette {
  const rgba = new Float32Array(PALETTE_SIZE * 4);
  const css: string[] = [];
  for (let i = 0; i < PALETTE_SIZE; i++) {
    const s = colours[i % Math.max(1, colours.length)] ?? 'color(srgb 0.5 0.5 0.5)';
    rgba.set(parseColour(s) ?? [0.5, 0.5, 0.5, 1], i * 4);
    css.push(s);
  }
  return { rgba, css, tokens: paletteTokens() };
}
