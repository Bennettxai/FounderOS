/**
 * Token colours for creatures, resolved on the main thread (B-01, §6.7).
 *
 * Every colour a creature draws with starts as a token: the Instrument inks
 * (`--in-*`), the department families (`--in-dept-N`) and the built-in
 * agents' kit tokens (`--g-cat-*`). They are read once per ground or accent
 * change through a probe element, never per frame, and handed to the GPU
 * (or a worker) as numbers.
 */
import { parseColour } from '../graph/scene/palette';
import { readInstrumentColours } from '../instrument/tokens';
import type { CreatureInks } from './gl';
import { creatureColours, familyToken, type CreatureColours, type HueFamily, type Rgb } from './palette';

const GREY: Rgb = [0.5, 0.5, 0.5];

/** The inks the creature program reads. */
export function readCreatureInks(root?: HTMLElement): CreatureInks {
  const c = readInstrumentColours([], root);
  return { ground: c.ground, ink24: c.ink24, ink56: c.ink56, ink100: c.ink100, signal: c.signal, alert: c.alert, dept: c.dept };
}

/** Resolve tokens to straight sRGB (one probe, one style read per token). */
export function resolveTokens(tokens: readonly string[], root: HTMLElement = document.documentElement): Map<string, Rgb> {
  const out = new Map<string, Rgb>();
  if (typeof document === 'undefined') return out;
  const probe = document.createElement('span');
  probe.style.display = 'none';
  root.appendChild(probe);
  try {
    for (const t of tokens) {
      if (out.has(t)) continue;
      probe.style.color = `var(${t})`;
      const c = parseColour(getComputedStyle(probe).color);
      out.set(t, c ? [c[0], c[1], c[2]] : GREY);
    }
  } finally {
    probe.remove();
  }
  return out;
}

/** A cache of family anchors by token, cleared when the ground or accent changes. */
export class AnchorCache {
  private map = new Map<string, Rgb>();
  get(token: string): Rgb {
    let v = this.map.get(token);
    if (!v) {
      v = resolveTokens([token]).get(token) ?? GREY;
      this.map.set(token, v);
    }
    return v;
  }
  /** The body for a creature (pure in family, seed and swatch). */
  colours(family: HueFamily, seed: number, swatch: number | null | undefined): CreatureColours {
    return creatureColours(family, this.get(familyToken(family, seed)), seed, swatch);
  }
  clear(): void {
    this.map.clear();
  }
}

/** Call `cb` when the app's ground, accent or theme changes (the root's attributes). */
export function onTokensChange(cb: () => void): () => void {
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => {};
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ground', 'data-accent', 'data-theme', 'class', 'style'] });
  return () => mo.disconnect();
}
