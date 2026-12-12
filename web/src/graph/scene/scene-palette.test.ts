// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import * as shaders from './gl/shaders';
import { BASE_TOKENS, PALETTE_SIZE, deptToken, paletteTokens } from './palette';

/**
 * W06-27: the engine's 16-entry palette is tokens only. Every entry names a
 * custom property the kit or fos.css defines, the department slots follow a
 * department's chart colour_token or --kg-dept-N, the shaders take colour
 * only from the palette uniform, and the no-raw-colour lint reads the GLSL
 * source strings like any other source.
 */
const SRC = fileURLToPath(new URL('../../', import.meta.url));
const css = ['styles/glass-base.css', 'styles/fos.css', 'styles/glass-motion.css'].map((f) => readFileSync(join(SRC, f), 'utf8')).join('\n');
const defined = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
const NO_RAW = fileURLToPath(new URL('../../../../scripts/fos/no-raw-colour', import.meta.url));
const dirs: string[] = [];
// Raw colours built from parts, so this file never trips the lint it tests.
const RAW_HEX = ['#', 'ff', '88', '00'].join('');
const RAW_FN = ['rg', 'b(1, 2, 3)'].join('');
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('the palette', () => {
  it('has 16 entries, each a token the kit or fos.css defines', () => {
    for (const colours of [[], ['chart-1', null, 'chart-4', 'not-a-token', '', 'chart-6', 'chart-2', 'chart-3']]) {
      const tokens = paletteTokens(colours);
      expect(tokens).toHaveLength(PALETTE_SIZE);
      for (const t of tokens) {
        expect(t, t).toMatch(/^--(kg-[a-z0-9-]+|chart-[1-8])$/);
        expect(defined.has(t), `${t} is defined`).toBe(true);
      }
    }
  });

  it('starts with the graph tokens, then one slot per department', () => {
    expect(paletteTokens().slice(0, 8)).toEqual([...BASE_TOKENS]);
    expect(paletteTokens().slice(8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `--kg-dept-${n}`));
    expect(deptToken(2, 'chart-4')).toBe('--chart-4');
    expect(deptToken(2, RAW_FN)).toBe('--kg-dept-3');
  });

  it('maps every --kg-* token to another token, never a raw colour', () => {
    const fos = readFileSync(join(SRC, 'styles/fos.css'), 'utf8');
    const decls = [...fos.matchAll(/(--kg-[a-z0-9-]+)\s*:\s*([^;]+);/g)];
    expect(decls.length).toBeGreaterThanOrEqual(19);
    for (const [, name, value] of decls) expect(value.trim(), name).toMatch(/^(var\(--[a-z0-9-]+\)|\d+ms)$/);
  });
});

describe('the shaders', () => {
  const sources = Object.entries(shaders).map(([name, v]) => [name, typeof v === 'function' ? (v as (r: boolean) => string)(true) + (v as (r: boolean) => string)(false) : String(v)] as const);

  it('take colour only from the palette uniform', () => {
    for (const [name, src] of sources) {
      // Every colour a fragment writes comes from vColour, which the vertex stage reads from uPalette,
      // or (the sprite program, W05-16) from the avatar atlas, which W05 paints from kit tokens.
      for (const m of src.matchAll(/outColour\s*=\s*([^;]+);/g)) expect(m[1], name).toMatch(name === 'SPRITE_FS' ? /^texture\(uSprites, vUv\) \* vA$/ : /vColour/);
      for (const m of src.matchAll(/vColour\s*=\s*([^;]+);/g)) expect(m[1], name).toMatch(/\bcol\b/);
      for (const m of src.matchAll(/vec4 col = ([^;]+);/g)) expect(m[1], name).toMatch(/^uPalette\[/);
    }
  });

  it('are read by the no-raw-colour lint, which passes on them and fails a raw colour in a GLSL string', () => {
    const shaderFile = join(SRC, 'graph/scene/gl/shaders.ts');
    const ok = spawnSync(process.execPath, [NO_RAW, shaderFile], { encoding: 'utf8' });
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
    expect(ok.stdout).toContain('(1 files)');
    const dir = mkdtempSync(join(tmpdir(), 'fos-glsl-'));
    dirs.push(dir);
    const bad = join(dir, 'bad-shader.ts');
    writeFileSync(bad, `export const FS = /* glsl */ \`void main() { outColour = vec4(0.0); } // was ${RAW_HEX}\`;\n`);
    const r = spawnSync(process.execPath, [NO_RAW, bad], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`raw colour "${RAW_HEX}"`);
  });
});
