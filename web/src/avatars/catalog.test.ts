import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACCESSORIES, CATALOG, CHARACTERS, PALETTES, fits } from './catalog';
import { TOKENS } from './test-tokens';

/** W05-01: the catalog. */
describe('avatar catalog', () => {
  it('has 12 characters with unique keys and names', () => {
    expect(CHARACTERS).toHaveLength(12);
    expect(new Set(CHARACTERS.map((c) => c.key)).size).toBe(12);
    expect(new Set(CHARACTERS.map((c) => c.name)).size).toBe(12);
    for (const c of CHARACTERS) expect(c.key).toMatch(/^[a-z][a-z0-9-]{1,30}$/);
  });

  it('names a palette for every kit categorical token, each defined in both modes', () => {
    const cats = Object.keys(TOKENS.dark).filter((k) => /^--g-cat-\d+$/.test(k));
    expect(PALETTES.map((p) => p.token).sort()).toEqual(cats.sort());
    for (const p of PALETTES) {
      expect(p.key).toMatch(/^cat-[0-9]{1,2}$/);
      expect(p.token).toBe(`--g-${p.key}`);
      expect(TOKENS.dark[p.token], `${p.token} dark`).toBeTruthy();
      expect(TOKENS.light[p.token], `${p.token} light`).toBeTruthy();
      expect(TOKENS.light[p.token]).not.toBe(TOKENS.dark[p.token]);
    }
  });

  it('lists only known accessories per character, and every accessory fits someone', () => {
    const known = new Set(ACCESSORIES.map((a) => a.key));
    for (const c of CHARACTERS) {
      expect(c.accessories.length).toBeGreaterThan(0);
      for (const a of c.accessories) expect(known.has(a), `${c.key}: ${a}`).toBe(true);
    }
    for (const a of known) expect(CHARACTERS.some((c) => c.accessories.includes(a))).toBe(true);
    expect(fits('nova', 'glasses')).toBe(false);
    expect(fits('pip', 'cap')).toBe(true);
    expect(fits('pip', null)).toBe(true);
  });

  it('fixes the built-ins: the Conductor is Orbit and the Studio agent is Quill', () => {
    expect(CATALOG.builtins.conductor?.character).toBe('orbit');
    expect(CATALOG.builtins.studio?.character).toBe('quill');
    for (const b of Object.values(CATALOG.builtins)) expect(PALETTES.some((p) => p.key === b.palette)).toBe(true);
  });

  it('has a version, and the Go copy matches it', () => {
    expect(Number.isInteger(CATALOG.version) && CATALOG.version >= 1).toBe(true);
    const go = JSON.parse(readFileSync(resolve(__dirname, '../../../desktop/backend-go/internal/founderos/agents/avatar_catalog.json'), 'utf8'));
    delete go._generated;
    expect(go).toEqual(CATALOG);
  });
});
