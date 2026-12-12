import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * W05-04: motion from kit tokens only. Every animation and transition in
 * avatars.css takes its duration from var(--dur-*) or var(--loop-*) and its
 * easing from var(--ease*); keyframes animate only transform and opacity;
 * opacity moves only on leaves (the glyphs).
 */
const css = readFileSync(resolve(__dirname, './avatars.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const LEAVES = /\.fav-(?:glyph|spark|z|z-2|z-wrap|speech|alert)\b/;
const DUR = /^(?:var\(--(?:dur|loop)-[\w-]+\)|calc\(var\(--(?:dur|loop)-[\w-]+\) \* [\d.]+\)|calc\(var\(--loop-breathe\) \* var\(--av-blink\)\))$/;
const EASE = /^var\(--ease(?:-[\w-]+)?\)$/;

type Rule = { selector: string; body: string };
function rules(text: string): Rule[] {
  const out: Rule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push({ selector: m[1]!.trim(), body: m[2]! });
  return out;
}
const keyframes = new Map<string, string>();
for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) keyframes.set(m[1]!, m[2]!);
const plain = css.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '').replace(/@media[^{]*\{/g, '');
const all = rules(plain);
function split(v: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of v) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ' ' && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const decl = (body: string, prop: string) => [...body.matchAll(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+);`, 'g'))].map((m) => m[1]!.trim());

describe('avatar motion', () => {
  it('has keyframes, and each animates only transform and opacity', () => {
    expect(keyframes.size).toBeGreaterThanOrEqual(8);
    for (const [name, body] of keyframes) {
      expect(name).toMatch(/^fav-/);
      for (const p of body.matchAll(/([\w-]+)\s*:/g)) expect(['transform', 'opacity'], `${name}: ${p[1]}`).toContain(p[1]);
    }
  });

  it('times every animation with kit durations and curves', () => {
    let n = 0;
    for (const r of all) {
      for (const v of decl(r.body, 'animation')) {
        if (v.startsWith('none')) continue;
        n++;
        // name duration easing [infinite] [alternate], split on spaces outside parentheses
        const parts = split(v);
        expect(parts.slice(3).every((x) => x === 'infinite' || x === 'alternate'), `${r.selector}: ${v}`).toBe(true);
        expect(keyframes.has(parts[0]!), parts[0]).toBe(true);
        expect(parts[1], v).toMatch(DUR);
        expect(parts[2], v).toMatch(EASE);
      }
      for (const v of decl(r.body, 'animation-name')) expect(keyframes.has(v)).toBe(true);
      for (const v of decl(r.body, 'animation-duration')) expect(v).toMatch(DUR);
      for (const v of decl(r.body, 'animation-timing-function')) expect(v).toMatch(EASE);
      for (const v of decl(r.body, 'animation-delay')) expect(v, v).toMatch(/var\(--(?:dur|loop)-[\w-]+\)/);
    }
    expect(n).toBeGreaterThanOrEqual(8);
  });

  it('transitions only transform and opacity, on kit durations and curves', () => {
    let n = 0;
    for (const r of all) {
      for (const v of decl(r.body, 'transition')) {
        if (v.startsWith('none')) continue;
        n++;
        const m = /^(transform|opacity)\s+(var\(--dur-[\w-]+\))\s+(var\(--ease[\w-]*\))$/.exec(v);
        expect(m, `${r.selector}: ${v}`).not.toBeNull();
        if (m![1] === 'opacity') expect(r.selector, 'opacity transitions only on leaves').toMatch(LEAVES);
      }
    }
    expect(n).toBeGreaterThanOrEqual(2);
  });

  it('fades only leaves: every keyframe with opacity runs on glyph selectors', () => {
    const fading = [...keyframes].filter(([, b]) => /opacity/.test(b)).map(([k]) => k);
    expect(fading).toEqual(['fav-z']);
    for (const r of all) {
      for (const v of [...decl(r.body, 'animation'), ...decl(r.body, 'animation-name')]) {
        const name = v.split(/\s+/)[0]!;
        if (fading.includes(name)) for (const sel of r.selector.split(',')) expect(sel.trim(), name).toMatch(LEAVES);
      }
    }
  });

  it('turns everything off under reduced motion, the OS setting and the app setting', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*:root:not\(\[data-motion='full'\]\) \.fav \*/);
    expect(css).toMatch(/:root\[data-motion='reduced'\] \.fav \*,\s*:root\[data-motion='reduced'\] \.fav \{\s*animation: none !important;\s*transition: none !important;/);
  });

  it('pauses off screen and in a hidden tab, and holds idle loops past the cap', () => {
    expect(css).toMatch(/\.fav\[data-offscreen\] \*,\s*:root\[data-av-hidden\] \.fav \* \{\s*animation-play-state: paused !important;/);
    expect(css).toMatch(/\.fav\[data-loop='hold'\]\[data-state='idle'\] \*/);
  });
});
