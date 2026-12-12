// @vitest-environment node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CURVE, CURVE_CSS } from './motion';

/**
 * C-28 (C §3.13, SPEC §3.3, §3.4): the Glass rules over web/src/canvas/**
 * and web/src/modules/work/**. No backdrop-filter anywhere (frost is
 * pre-baked); no raw colour (every colour is a token); motion through the
 * one curve's tokens only, with no springs and no bounce. And every canvas
 * token in tokens.css is an alias of a kit token that exists.
 */
const web = fileURLToPath(new URL('../../', import.meta.url));
const ROOTS = ['src/canvas', 'src/modules/work'];

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Source without comments, so a comment that names a rule never trips it. */
function code(p: string): string {
  const s = readFileSync(p, 'utf8');
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

const sources = ROOTS.flatMap((r) => files(join(web, r))).map((p) => ({ path: relative(web, p), text: code(p) }));

function hits(re: RegExp, allow: (path: string, match: string) => boolean = () => false): string[] {
  const out: string[] = [];
  for (const f of sources)
    for (const m of f.text.matchAll(re)) if (!allow(f.path, m[0])) out.push(`${f.path}: ${m[0]}`);
  return out;
}

const NAMED = /\b(?:color|background(?:-color)?|border(?:-[a-z]+)?-color|fill|stroke|outline-color|box-shadow)\s*:\s*[^;{}]*\b(?:white|black|red|green|blue|gray|grey|yellow|orange|purple|pink)\b/gi;

describe('glass rules (C-28)', () => {
  it('scans a real tree', () => {
    expect(sources.some((f) => f.path === 'src/canvas/canvas.css')).toBe(true);
    expect(sources.some((f) => f.path.startsWith('src/modules/work/'))).toBe(true);
  });

  it('no backdrop-filter, in CSS, style objects or classes', () => {
    expect(hits(/backdrop-filter|backdropFilter|backdrop-blur|backdrop-saturate/g)).toEqual([]);
  });

  it('no raw colour: no hex, rgb, hsl, oklch, lab or named colours', () => {
    expect(hits(/#[0-9a-fA-F]{3,8}\b(?![-\w])/g, (_p, m) => /^#\d+$/.test(m) && m.length <= 4)).toEqual([]);
    expect(hits(/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/g)).toEqual([]);
    expect(hits(NAMED)).toEqual([]);
  });

  it('motion: the one curve only, as tokens; no springs and no bounce', () => {
    // The curve is defined once, in tokens.css, and mirrored once in motion.ts for JS-driven glides.
    expect(hits(/cubic-bezier\([^)]*\)/g, (p) => p === 'src/canvas/tokens.css' || p === 'src/canvas/motion.ts')).toEqual([]);
    const norm = (s: string) => s.replace(/\s+/g, '').replace(/0\./g, '.');
    expect(norm(CURVE_CSS)).toBe('cubic-bezier(.2,.7,.2,1)');
    expect(CURVE).toEqual([0.2, 0.7, 0.2, 1]);
    const tokens = readFileSync(join(web, 'src/canvas/tokens.css'), 'utf8');
    expect(norm(/--canvas-ease:\s*([^;]+);/.exec(tokens)![1]!)).toBe('cubic-bezier(.2,.7,.2,1)');
    // CSS transitions and animations take their timing from the canvas tokens.
    for (const f of sources.filter((s) => s.path.endsWith('.css'))) {
      for (const m of f.text.matchAll(/(?:transition|animation)(?:-timing-function|-duration)?\s*:\s*([^;]+);/g)) {
        const v = m[1]!.replace(/var\(--[a-z0-9-]+\)/g, 'TOKEN');
        if (v.trim() === 'none') continue;
        expect(v, `${f.path}: ${m[0]}`).not.toMatch(/\b(?:ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)\b|\d+m?s\b/);
      }
    }
    expect(hits(/\b(?:spring|bounce|overshoot)\b/gi)).toEqual([]);
    // No Tailwind motion utilities in the work page: they bring their own curves.
    expect(hits(/\b(?:ease-(?:in|out|in-out|linear)|duration-\d+|animate-(?:bounce|ping|pulse|spin))\b/g)).toEqual([]);
  });

  it('every canvas token is an alias of a kit token that exists', () => {
    const tokens = readFileSync(join(web, 'src/canvas/tokens.css'), 'utf8');
    const kit = ['src/styles/glass-base.css', 'src/styles/glass-motion.css', 'src/styles/fos.css'].map((p) => readFileSync(join(web, p), 'utf8')).join('\n');
    const defs = [...tokens.matchAll(/(--(?:canvas|window)-[a-z-]+):\s*([^;]+);/g)];
    expect(defs.length).toBeGreaterThan(5);
    for (const [, name, value] of defs) {
      if (name === '--canvas-ease' || name === '--canvas-dur-arrange') continue;
      const ref = /^var\((--[a-z0-9-]+)\)$/.exec(value!.trim());
      expect(ref, `${name} is var(--kit-token)`).not.toBeNull();
      expect(kit.includes(`${ref![1]}:`), `${ref![1]} exists in the kit`).toBe(true);
    }
  });
});
