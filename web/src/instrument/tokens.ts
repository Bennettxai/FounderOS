/**
 * Instrument tokens in code (spec/v3/workstreams/B-brain.md §4.1, B-01).
 *
 * The values live in `tokens.css` as aliases of kit tokens. The renderer
 * resolves them to straight RGBA once per ground or accent change through a
 * probe element (it follows var() chains and color-mix), never per frame.
 */
import './tokens.css';
import { parseColour, type Rgba } from '../graph/scene/palette';

/** The Instrument's 8 department families (Q-B-15): `--in-dept-N`, aliases of the kit tokens below, in dial order. */
export const IN_DEPT_TOKENS = ['--in-dept-1', '--in-dept-2', '--in-dept-3', '--in-dept-4', '--in-dept-5', '--in-dept-6', '--in-dept-7', '--in-dept-8'] as const;
/** What each --in-dept-N aliases (tokens.test.ts checks this against tokens.css). */
export const IN_DEPT_ALIASES = ['--g-cat-11', '--g-ok', '--chart-1', '--g-cat-7', '--g-cat-8', '--chart-3', '--g-cat-10', '--chart-2'] as const;

/** The Instrument's colour tokens. */
export const IN_COLOUR_TOKENS = ['--in-ground', '--in-ink-100', '--in-ink-56', '--in-ink-24', '--in-signal', '--in-alert', ...IN_DEPT_TOKENS] as const;

/**
 * A department's Instrument family token: a department whose colour_token
 * names chart-N takes --in-dept-N; the rest take their dial position's.
 * (2.1's --kg-dept-N anchors collapse into one blue under the Ice accent, Q-B-15.)
 */
export function instrumentDeptToken(slot: number, colourToken: string | null | undefined): string {
  const m = /^chart-([1-8])$/.exec((colourToken ?? '').trim());
  return IN_DEPT_TOKENS[m ? Number(m[1]) - 1 : slot % 8];
}
export type InColourToken = (typeof IN_COLOUR_TOKENS)[number];

/** Every --in-* token tokens.css defines (colours, strokes, type, motion). */
export const IN_TOKENS = [
  ...IN_COLOUR_TOKENS,
  '--in-ink',
  '--in-stroke',
  '--in-stroke-dept',
  '--in-font-mono',
  '--in-font-display',
  '--in-track',
  '--in-dur-ui',
  '--in-dur-lock',
  '--in-dur-camera',
  '--in-dur-rotate',
  '--in-step-grow',
] as const;

export type InstrumentColours = {
  ground: Rgba;
  ink100: Rgba;
  ink56: Rgba;
  ink24: Rgba;
  signal: Rgba;
  alert: Rgba;
  /** Department slot 0..7 (straight RGBA). */
  dept: Rgba[];
  /** The computed CSS colour of each token, for the 2D overlay (fades use globalAlpha, never a built colour string). */
  css: Record<string, string>;
  /** Computed CSS colour of department slot 0..7. */
  deptCss: string[];
  /** Font families for the overlay. */
  mono: string;
  display: string;
};

const FALLBACK: Rgba = [0.5, 0.5, 0.5, 1];

/** Resolve the Instrument's colours (one style read per token). `deptColours` are the departments' colour_token values by slot. */
export function readInstrumentColours(deptColours: readonly (string | null | undefined)[] = [], root: HTMLElement = document.documentElement): InstrumentColours {
  const probe = document.createElement('span');
  probe.style.display = 'none';
  root.appendChild(probe);
  const css: Record<string, string> = {};
  const read = (token: string): Rgba => {
    probe.style.color = `var(${token})`;
    const c = getComputedStyle(probe).color;
    css[token] = c;
    return parseColour(c) ?? FALLBACK;
  };
  try {
    const out: InstrumentColours = {
      ground: read('--in-ground'),
      ink100: read('--in-ink-100'),
      ink56: read('--in-ink-56'),
      ink24: read('--in-ink-24'),
      signal: read('--in-signal'),
      alert: read('--in-alert'),
      dept: [],
      deptCss: [],
      css,
      mono: '',
      display: '',
    };
    for (let i = 0; i < 8; i++) {
      const t = instrumentDeptToken(i, deptColours[i]);
      out.dept.push(read(t));
      out.deptCss.push(css[t]);
    }
    const cs = getComputedStyle(root);
    out.mono = cs.getPropertyValue('--in-font-mono').trim() || 'monospace';
    out.display = cs.getPropertyValue('--in-font-display').trim() || 'sans-serif';
    return out;
  } finally {
    probe.remove();
  }
}
