// B-01 (spec/v3/workstreams/B-brain.md §4.1, L-B-1): every --in-* colour
// resolves to a kit token, never a raw value, and the no-raw-colour lint plus
// its GLSL rule find nothing in web/src/instrument and web/src/creatures.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IN_COLOUR_TOKENS, IN_DEPT_ALIASES, IN_DEPT_TOKENS, IN_TOKENS } from './tokens';
// @ts-expect-error: a plain .mjs script with no type declarations.
import { scanText } from '../../../scripts/fos/instrument/glsl-colour.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '../..');
const REPO = path.resolve(WEB, '..');
const css = readFileSync(path.join(HERE, 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const KIT = readFileSync(path.join(WEB, 'src/styles/glass-base.css'), 'utf8');

/** Every declaration of a custom property in a stylesheet: name -> values (one per rule that sets it). */
function declarations(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const list = out.get(m[1]) ?? [];
    list.push(m[2].trim());
    out.set(m[1], list);
  }
  return out;
}
const mine = declarations(css);
const kit = declarations(KIT);

const VAR = /^var\((--[\w-]+)\)$/;
const MIX = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, transparent\)$/;

/** Follow a value to the kit token it ends at, or throw. */
function kitRoot(value: string, seen: string[] = []): string {
  const m = VAR.exec(value) ?? MIX.exec(value);
  if (!m) throw new Error(`not an alias of a token: ${value}`);
  const name = m[1];
  if (seen.includes(name)) throw new Error(`cycle: ${[...seen, name].join(' -> ')}`);
  if (name.startsWith('--in-')) {
    const values = mine.get(name);
    if (!values) throw new Error(`${name} is not defined in tokens.css`);
    // Every rule's value must end at a kit token (the white ground overrides --in-ink).
    const roots = values.map((v) => kitRoot(v, [...seen, name]));
    return roots[0];
  }
  if (!kit.has(name)) throw new Error(`${name} is not a kit token in glass-base.css`);
  return name;
}

describe('Instrument tokens (B-01)', () => {
  it('defines every token in IN_TOKENS, and nothing else', () => {
    expect(new Set(mine.keys())).toEqual(new Set([...IN_TOKENS, '--ease-instrument']));
  });

  it.each(IN_COLOUR_TOKENS)('%s resolves to a kit token on every ground', (t) => {
    const values = mine.get(t)!;
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) expect(kitRoot(v)).toMatch(/^--(g|ground|chart)-/);
  });

  it('the 8 department families alias the kit tokens IN_DEPT_ALIASES names, none of them pink', () => {
    IN_DEPT_TOKENS.forEach((t, i) => expect(mine.get(t)).toEqual([`var(${IN_DEPT_ALIASES[i]})`]));
    expect(IN_DEPT_ALIASES).not.toContain('--g-cat-9');
  });

  it('the ink alias exists for both dark and white grounds, each ending at a kit ink', () => {
    expect(mine.get('--in-ink')!.map((v) => kitRoot(v))).toEqual(['--g-ink', '--g-ink-inverse']);
  });

  it('the ink opacities are 100, 56 and 24 percent of one ink', () => {
    expect(mine.get('--in-ink-56')![0]).toMatch(/var\(--in-ink\) 56%/);
    expect(mine.get('--in-ink-24')![0]).toMatch(/var\(--in-ink\) 24%/);
  });

  it('non-colour tokens are plain lengths, durations, families or the one curve', () => {
    expect(mine.get('--in-stroke')).toEqual(['1px']);
    expect(mine.get('--in-stroke-dept')).toEqual(['2px']);
    expect(mine.get('--ease-instrument')).toEqual(['cubic-bezier(0.2, 0.7, 0.2, 1)']);
    for (const t of ['--in-dur-ui', '--in-dur-lock', '--in-dur-camera', '--in-dur-rotate', '--in-step-grow']) expect(mine.get(t)![0]).toMatch(/^\d+ms$/);
    expect(kitRoot(mine.get('--in-font-mono')![0])).toBe('--g-font-mono');
  });

  it('the no-raw-colour lint finds 0 raw colours in instrument/ and creatures/', () => {
    const out = execFileSync('node', [path.join(REPO, 'scripts/fos/no-raw-colour'), path.join(WEB, 'src/instrument'), path.join(WEB, 'src/creatures')], { encoding: 'utf8' });
    expect(out).toMatch(/no-raw-colour: ok/);
  });

  it('the GLSL rule finds 0 raw colours in shader source in instrument/ and creatures/', () => {
    const out = execFileSync('node', [path.join(REPO, 'scripts/fos/instrument/glsl-colour.mjs')], { encoding: 'utf8' });
    expect(out).toMatch(/glsl-colour: ok/);
  });

  it('the GLSL rule catches a numeric vec3 or vec4 and allows zero and non-literal vectors', () => {
    expect(scanText('vec3 c = vec3(0.92, 0.95, 0.98);')).toHaveLength(1);
    expect(scanText('o = vec4(1.0, 0.5, 0.2, 1.0);')).toHaveLength(1);
    expect(scanText('vec3 g = vec3(.5);')).toHaveLength(1);
    expect(scanText('o = vec4(0.0); n = vec3(p, sqrt(1.0 - d));')).toHaveLength(0);
  });
});
