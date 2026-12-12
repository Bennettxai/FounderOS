/**
 * The FounderOS Glass appearance model (SPEC §4.3, D13).
 *
 * Attributes on <html>:
 *   data-ground        white | grey | black | dots   (resolved; `auto` never lands here)
 *   data-mode          light | dark                  (derived: white is light) + `.dark` class
 *   data-accent        ice | lime | ember | mint
 *   data-transparency  full | reduced
 *   data-motion        full | reduced
 *
 * Preferences persist to localStorage (works in Electron and SPAs) and to a
 * cookie (so server-rendered apps can paint the right ground first).
 */

export const GROUNDS = ['white', 'grey', 'black', 'dots'] as const;
export const ACCENTS = ['ice', 'lime', 'ember', 'mint'] as const;

export type Ground = (typeof GROUNDS)[number];
export type GroundPref = Ground | 'auto';
export type Accent = (typeof ACCENTS)[number];
export type Pref = 'auto' | 'full' | 'reduced';
export type Mode = 'light' | 'dark';

export type AppearancePrefs = {
  ground: GroundPref;
  accent: Accent;
  transparency: Pref;
  motion: Pref;
};

export type AppearanceResolved = {
  ground: Ground;
  mode: Mode;
  accent: Accent;
  transparency: 'full' | 'reduced';
  motion: 'full' | 'reduced';
};

export const STORAGE_KEY = 'fos-appearance';
export const DEFAULT_PREFS: AppearancePrefs = { ground: 'auto', accent: 'ice', transparency: 'auto', motion: 'auto' };
/** The dark ground `auto` resolves to on a dark OS. */
export const DEFAULT_DARK_GROUND: Ground = 'grey';

export const GROUND_LABELS: Record<GroundPref, { name: string; blurb: string }> = {
  white: { name: 'White', blurb: 'Light ground, graphite ink' },
  grey: { name: 'Grey', blurb: 'The default dark ground' },
  black: { name: 'Black', blurb: 'Near black, deepest contrast' },
  dots: { name: 'Dots', blurb: 'Black with a dot grid' },
  auto: { name: 'System', blurb: 'White when your OS is light, Grey when it is dark' },
};

export const ACCENT_LABELS: Record<Accent, { name: string; blurb: string }> = {
  ice: { name: 'Ice', blurb: 'Blue-white signal and glow' },
  lime: { name: 'Lime', blurb: 'Green signal, lime second' },
  ember: { name: 'Ember', blurb: 'Red signal, orange second' },
  mint: { name: 'Mint', blurb: 'Bright green-cyan signal' },
};

export function modeFor(ground: Ground): Mode {
  return ground === 'white' ? 'light' : 'dark';
}

export function isGround(v: unknown): v is Ground {
  return typeof v === 'string' && (GROUNDS as readonly string[]).includes(v);
}
export function isAccent(v: unknown): v is Accent {
  return typeof v === 'string' && (ACCENTS as readonly string[]).includes(v);
}

/** Merge stored or partial preferences over the defaults, dropping anything invalid. */
export function normalisePrefs(raw: unknown, defaults: AppearancePrefs = DEFAULT_PREFS): AppearancePrefs {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pref = (v: unknown, d: Pref): Pref => (v === 'auto' || v === 'full' || v === 'reduced' ? v : d);
  return {
    ground: o.ground === 'auto' || isGround(o.ground) ? (o.ground as GroundPref) : defaults.ground,
    accent: isAccent(o.accent) ? o.accent : defaults.accent,
    transparency: pref(o.transparency, defaults.transparency),
    motion: pref(o.motion, defaults.motion),
  };
}

export type SystemSignals = { prefersLight: boolean; reducedTransparency: boolean; reducedMotion: boolean };

export function resolve(prefs: AppearancePrefs, sys: SystemSignals): AppearanceResolved {
  const ground = prefs.ground === 'auto' ? (sys.prefersLight ? 'white' : DEFAULT_DARK_GROUND) : prefs.ground;
  return {
    ground,
    mode: modeFor(ground),
    accent: prefs.accent,
    transparency: prefs.transparency === 'auto' ? (sys.reducedTransparency ? 'reduced' : 'full') : prefs.transparency,
    motion: prefs.motion === 'auto' ? (sys.reducedMotion ? 'reduced' : 'full') : prefs.motion,
  };
}

/** Attributes for <html>, for server rendering or for applying on the client. */
export function htmlAttributes(r: AppearanceResolved): Record<string, string> {
  return {
    'data-ground': r.ground,
    'data-mode': r.mode,
    'data-accent': r.accent,
    'data-transparency': r.transparency,
    'data-motion': r.motion,
  };
}

/**
 * The pre-paint script: put it first in <head> so the first paint already has
 * the right ground. It is static for a given `defaults`, so a CSP can allow it
 * by hash (scripts/print-csp-hash.ts).
 */
export function appearanceScript(defaults: AppearancePrefs = DEFAULT_PREFS): string {
  const d = JSON.stringify(defaults);
  return `(function(){try{var D=${d},K='${STORAGE_KEY}',p={};try{p=JSON.parse(localStorage.getItem(K)||'null')||{}}catch(e){}if(!p.ground){var c=document.cookie.match(/(?:^|; )${STORAGE_KEY}=([^;]*)/);if(c){try{p=JSON.parse(decodeURIComponent(c[1]))}catch(e){}}}var q=function(m){return window.matchMedia&&matchMedia(m).matches};var G=['white','grey','black','dots'],A=['ice','lime','ember','mint'],P=['auto','full','reduced'];var g=p.ground==='auto'||G.indexOf(p.ground)>=0?p.ground:D.ground;if(g==='auto')g=q('(prefers-color-scheme: light)')?'white':'${DEFAULT_DARK_GROUND}';var a=A.indexOf(p.accent)>=0?p.accent:D.accent;var t=P.indexOf(p.transparency)>=0?p.transparency:D.transparency;if(t==='auto')t=q('(prefers-reduced-transparency: reduce)')?'reduced':'full';var m=P.indexOf(p.motion)>=0?p.motion:D.motion;if(m==='auto')m=q('(prefers-reduced-motion: reduce)')?'reduced':'full';var h=document.documentElement;h.setAttribute('data-ground',g);h.setAttribute('data-mode',g==='white'?'light':'dark');h.classList.toggle('dark',g!=='white');h.setAttribute('data-accent',a);h.setAttribute('data-transparency',t);h.setAttribute('data-motion',m)}catch(e){}})();`;
}

// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
