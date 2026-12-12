/**
 * Creature body colour (spec/v3/workstreams/B-brain.md §6.7).
 *
 * The hue anchor is the department's token (`--kg-dept-N`, or its chart
 * `colour_token`), resolved by the renderer. The body is generated in OKLCH
 * on the Instrument ground: L 0.74 to 0.82, C 0.10 to 0.15, hue +/-10 degrees
 * and L +/-0.04 from the creature seed (fnv1a32 of the agent id), so siblings
 * differ without being twins. The body never depends on state.
 * The Conductor is pearl: L 0.93, C 0.015, on the ink's hue.
 */
import { hash01 } from './rig';

export type Rgb = [number, number, number];
export type Oklch = { L: number; C: number; h: number };

/** FNV-1a 32 bit (the same hash as 2.1's avatar default rule and the fixtures). */
export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
export const srgbToLinear = (c: Rgb): Rgb => [toLin(c[0]), toLin(c[1]), toLin(c[2])];
export const linearToSrgb = (c: Rgb): Rgb => [toSrgb(c[0]), toSrgb(c[1]), toSrgb(c[2])];

/** Linear sRGB to OKLCH (h in degrees). */
export function linearToOklch([r, g, b]: Rgb): Oklch {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

/** OKLCH to linear sRGB (unclamped). */
export function oklchToLinear({ L, C, h }: Oklch): Rgb {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

const inGamut = (c: Rgb) => c.every((v) => v >= -1e-4 && v <= 1 + 1e-4);
const clampRgb = (c: Rgb): Rgb => [Math.min(1, Math.max(0, c[0])), Math.min(1, Math.max(0, c[1])), Math.min(1, Math.max(0, c[2]))];

/** OKLCH to linear sRGB, reducing chroma until it fits the gamut. */
export function oklchToLinearInGamut(c: Oklch): Rgb {
  let C = c.C;
  for (let i = 0; i < 24; i++) {
    const out = oklchToLinear({ ...c, C });
    if (inGamut(out)) return clampRgb(out);
    C *= 0.92;
  }
  return clampRgb(oklchToLinear({ ...c, C: 0 }));
}

export const BODY = { L: 0.78, dL: 0.04, C: 0.125, dC: 0.025, dH: 10, lowerDL: 0.06, minL: 0.6 };
export const PEARL = { L: 0.93, C: 0.015 };

export type CreatureColours = {
  /** Body, linear sRGB. */
  body: Rgb;
  /** The darker ambient below (body L - 0.06), linear sRGB. */
  low: Rgb;
  oklch: Oklch;
};

/** A worker's body from its department's anchor colour (straight sRGB 0..1) and its seed. `hueShift` (degrees) is the look-dev slider only. */
export function workerColours(anchorSrgb: Rgb, seed: number, hueShift = 0): CreatureColours {
  const anchor = linearToOklch(srgbToLinear(anchorSrgb));
  const u = (n: number) => hash01(seed >>> 0, n) * 2 - 1;
  const ok: Oklch = {
    L: BODY.L + u(11) * BODY.dL,
    C: BODY.C + u(12) * BODY.dC,
    h: (anchor.h + u(13) * BODY.dH + hueShift + 720) % 360,
  };
  return { body: oklchToLinearInGamut(ok), low: oklchToLinearInGamut({ ...ok, L: ok.L - BODY.lowerDL }), oklch: ok };
}

/** The Conductor's pearl body, on the ink's hue. */
export function conductorColours(inkSrgb: Rgb): CreatureColours {
  const ink = linearToOklch(srgbToLinear(inkSrgb));
  const ok: Oklch = { L: PEARL.L, C: PEARL.C, h: ink.h };
  return { body: oklchToLinearInGamut(ok), low: oklchToLinearInGamut({ ...ok, L: ok.L - BODY.lowerDL }), oklch: ok };
}

/** WCAG relative luminance of a linear sRGB colour. */
export const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** WCAG contrast ratio of two linear sRGB colours. */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/*
 * Families, variants and swatches (B-44, §6.7, Q-B-15).
 *
 * A creature's hue family is its department's Instrument family token
 * (`dept-1` .. `dept-8`, i.e. `--in-dept-N`), `builtin` for built-in agents
 * and agents with no department (the kit's `--g-cat-*`, never pink), or
 * `conductor` (pearl). The Go service names the family (creature.go); the
 * web only resolves it to a token.
 *
 * The body is a pure function of (family anchor, seed, swatch): never of
 * state. With no swatch, the seed picks one of 8 fixed variants inside the
 * §6.7 box (hue +/-10 degrees, L 0.74 to 0.82, C 0.10 to 0.15), so siblings
 * differ, every surface (layer, Brain, atlas, SVG) agrees, and the atlas
 * keys its cells by look rather than by agent (1,000 agents still fit one
 * 4096 px texture, B-47). A chosen swatch is one of 6 fixed points in the
 * same box.
 */
export const HUE_FAMILIES = ['dept-1', 'dept-2', 'dept-3', 'dept-4', 'dept-5', 'dept-6', 'dept-7', 'dept-8', 'builtin', 'conductor'] as const;
export type HueFamily = (typeof HUE_FAMILIES)[number];
export const isHueFamily = (s: unknown): s is HueFamily => typeof s === 'string' && (HUE_FAMILIES as readonly string[]).includes(s);

/** The kit tokens built-in agents take, by seed (2.1's palettes without the pink one, §6.7 and §6.8). */
export const BUILTIN_TOKENS = ['--g-cat-7', '--g-cat-8', '--g-cat-10', '--g-cat-11'] as const;

/** The token a family's anchor hue comes from. `conductor` reads the ink (its body is pearl on the ink's hue). */
export function familyToken(family: HueFamily, seed: number): string {
  if (family === 'conductor') return '--in-ink-100';
  if (family === 'builtin') return BUILTIN_TOKENS[(seed >>> 0) % BUILTIN_TOKENS.length];
  return `--in-${family}`;
}

/** One point in the body box: hue offset (degrees), absolute L and C. */
export type BodyPoint = { dh: number; L: number; C: number };

/** The 8 default variants (seed mod 8). Every one sits inside L 0.74..0.82, C 0.10..0.15, hue +/-10. */
export const VARIANTS: readonly BodyPoint[] = [
  { dh: 0, L: 0.78, C: 0.125 },
  { dh: -6, L: 0.81, C: 0.115 },
  { dh: 6, L: 0.75, C: 0.135 },
  { dh: -10, L: 0.76, C: 0.125 },
  { dh: 10, L: 0.8, C: 0.125 },
  { dh: -3, L: 0.74, C: 0.145 },
  { dh: 3, L: 0.82, C: 0.105 },
  { dh: 8, L: 0.77, C: 0.1 },
];

/** The 6 swatches an owner may pick in a family (B-53): three lightness steps on each side of the anchor hue. */
export const SWATCHES: readonly BodyPoint[] = [
  { dh: -8, L: 0.74, C: 0.14 },
  { dh: 8, L: 0.74, C: 0.14 },
  { dh: -8, L: 0.78, C: 0.125 },
  { dh: 8, L: 0.78, C: 0.125 },
  { dh: -8, L: 0.82, C: 0.11 },
  { dh: 8, L: 0.82, C: 0.11 },
];
export const SWATCH_COUNT = SWATCHES.length;

/** Which body point a creature draws with: its swatch, else its seed's variant. */
export function bodyPoint(seed: number, swatch: number | null | undefined): BodyPoint {
  if (swatch !== null && swatch !== undefined && swatch >= 0 && swatch < SWATCHES.length) return SWATCHES[swatch];
  return VARIANTS[(seed >>> 0) % VARIANTS.length];
}

/** A stable key for a creature's look (the atlas dedupes cells by it). */
export function lookKey(family: HueFamily, seed: number, swatch: number | null | undefined): string {
  if (family === 'conductor') return 'conductor';
  const tok = familyToken(family, seed);
  return swatch !== null && swatch !== undefined && swatch >= 0 && swatch < SWATCHES.length ? `${tok}:s${swatch}` : `${tok}:v${(seed >>> 0) % VARIANTS.length}`;
}

/**
 * The body from a family anchor (straight sRGB 0..1, the resolved token)
 * and a body point. There is no state parameter: the body never changes
 * with state (D44, CR46).
 */
export function bodyColours(anchorSrgb: Rgb, point: BodyPoint): CreatureColours {
  const anchor = linearToOklch(srgbToLinear(anchorSrgb));
  const ok: Oklch = { L: Math.max(BODY.minL, point.L), C: point.C, h: (anchor.h + point.dh + 720) % 360 };
  return { body: oklchToLinearInGamut(ok), low: oklchToLinearInGamut({ ...ok, L: ok.L - BODY.lowerDL }), oklch: ok };
}

/** A creature's body: pearl for the Conductor, else its family anchor at its swatch or variant. */
export function creatureColours(family: HueFamily, anchorSrgb: Rgb, seed: number, swatch: number | null | undefined): CreatureColours {
  if (family === 'conductor') return conductorColours(anchorSrgb);
  return bodyColours(anchorSrgb, bodyPoint(seed, swatch));
}

/**
 * The same body as a CSS colour derived from the token (relative colour
 * syntax), for DOM surfaces that draw without the GPU (`<CreatureSvg>`).
 * Derived from a token, never a raw value.
 */
export function bodyCss(family: HueFamily, seed: number, swatch: number | null | undefined, dL = 0): string {
  const tok = familyToken(family, seed);
  if (family === 'conductor') return `oklch(from var(${tok}) ${(PEARL.L + dL).toFixed(3)} ${PEARL.C} h)`;
  const p = bodyPoint(seed, swatch);
  return `oklch(from var(${tok}) ${(Math.max(BODY.minL, p.L) + dL).toFixed(3)} ${p.C} calc(h + ${p.dh}))`;
}
