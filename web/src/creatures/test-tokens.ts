/**
 * Test helper (never shipped): token values resolved from the kit's
 * glass-base.css and the Instrument's tokens.css, following var() chains and
 * `color-mix(in srgb, var(--x) N%, transparent)`, on the default dark ground
 * under each accent. Colours come back as straight sRGB 0..1 with alpha.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const KIT = readFileSync(resolve(__dirname, '../styles/glass-base.css'), 'utf8');
const IN = readFileSync(resolve(__dirname, '../instrument/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every block whose selector starts with `selectorStart` (later blocks win). */
function block(css: string, selectorStart: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = css.indexOf(selectorStart);
  if (i < 0) throw new Error(`no block ${selectorStart}`);
  while (i >= 0) {
    const open = css.indexOf('{', i);
    const close = css.indexOf('\n}', open);
    for (const m of css.slice(open + 1, close).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    i = css.indexOf(selectorStart, close);
  }
  return out;
}

export const ACCENTS = ['ice', 'lime', 'ember', 'mint'] as const;
export type Accent = (typeof ACCENTS)[number];

/** Every token on the dark ground under an accent (ice is the default). */
export function tokensFor(accent: Accent = 'ice'): Record<string, string> {
  const base = { ...block(KIT, ':root {'), ...block(KIT, ':root,\n:root[data-ground] {'), ...block(IN, ':root,\n:root[data-ground] {') };
  if (accent !== 'ice') Object.assign(base, block(KIT, `:root[data-accent='${accent}'] {`));
  return base;
}

export type Rgba = [number, number, number, number];

function hex(v: string): Rgba | null {
  const m = /^#([0-9a-f]{6})$/i.exec(v);
  if (!m) return null;
  const n = (k: number) => parseInt(m[1].slice(k, k + 2), 16) / 255;
  return [n(0), n(2), n(4), 1];
}

/** A token's colour: var() chains followed, color-mix with transparent as alpha. */
export function colour(token: string, accent: Accent = 'ice'): Rgba {
  const t = tokensFor(accent);
  const walk = (v: string, depth = 0): Rgba => {
    if (depth > 12) throw new Error(`token loop at ${v}`);
    const h = hex(v);
    if (h) return h;
    const ref = /^var\((--[\w-]+)\)$/.exec(v);
    if (ref) {
      const next = t[ref[1]];
      if (!next) throw new Error(`undefined token ${ref[1]}`);
      return walk(next, depth + 1);
    }
    const mix = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, transparent\)$/.exec(v);
    if (mix) {
      const c = walk(`var(${mix[1]})`, depth + 1);
      return [c[0], c[1], c[2], c[3] * (Number(mix[2]) / 100)];
    }
    throw new Error(`cannot resolve ${v}`);
  };
  return walk(`var(${token})`);
}

/** `top` composited over an opaque `ground`, in sRGB as the browser does. */
export function over(top: Rgba, ground: Rgba): [number, number, number] {
  const a = top[3];
  return [top[0] * a + ground[0] * (1 - a), top[1] * a + ground[1] * (1 - a), top[2] * a + ground[2] * (1 - a)];
}
