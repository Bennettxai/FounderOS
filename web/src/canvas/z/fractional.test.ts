import { describe, expect, it } from 'vitest';
import { DIGITS, MAX_KEY, RENUMBER_AT, compareKeys, evenKeys, isValidKey, keyAfter, keyBefore, keyBetween, maxKey, needsRenumber, renumber, zRanks } from './fractional';

/**
 * C-15 (C §3.2): fractional z keys. Base 62, compared bytewise, at most 64
 * chars; a key past 48 chars triggers one renumbering of the space, which
 * keeps the order; z maps to z-index by rank.
 */

/** A seeded PRNG (mulberry32), so a failure reproduces. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('fractional z', () => {
  it('digits sort bytewise in base-62 order', () => {
    expect(DIGITS).toHaveLength(62);
    expect([...DIGITS].sort().join('')).toBe(DIGITS);
    expect(compareKeys('Z', 'a')).toBeLessThan(0);
    expect(compareKeys('V', 'V1')).toBeLessThan(0);
  });

  it('10,000 random inserts keep order; every key valid and at most 64 chars after renumbering', () => {
    const rand = rng(20261211);
    // The list is the true order; keys must sort the same way.
    let items: { id: string; z: string }[] = [];
    let renumbers = 0;
    let longest = 0;
    for (let i = 0; i < 10_000; i++) {
      const at = Math.floor(rand() * (items.length + 1));
      // Bias towards hot spots (bring-to-front and repeated inserts in one gap), the worst case for key length.
      const pos = rand() < 0.3 ? items.length : rand() < 0.5 ? Math.min(at, 1) : at;
      const lo = items[pos - 1]?.z ?? null;
      const hi = items[pos]?.z ?? null;
      const z = keyBetween(lo, hi);
      if (!isValidKey(z) || (lo !== null && compareKeys(lo, z) >= 0) || (hi !== null && compareKeys(z, hi) >= 0)) throw new Error(`bad key ${z} between ${lo} and ${hi}`);
      items.splice(pos, 0, { id: `w${String(i).padStart(5, '0')}`, z });
      // The engine checks the keys a batch writes (frontOps); here the new key is the only one that changed.
      if (needsRenumber([z])) {
        renumbers++;
        const fresh = renumber(items);
        items = items.map((x) => ({ ...x, z: fresh.get(x.id) ?? x.z }));
      }
      for (const x of items) if (x.z.length > longest) longest = x.z.length;
    }
    expect(longest).toBeLessThanOrEqual(MAX_KEY);
    const sorted = [...items].sort((a, b) => compareKeys(a.z, b.z));
    expect(sorted.map((x) => x.id)).toEqual(items.map((x) => x.id));
    expect(new Set(items.map((x) => x.z)).size).toBe(items.length);
    expect(renumbers).toBeGreaterThan(0);
  });

  it('bring to front grows a key by one char only every 61 steps', () => {
    let k: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 61 * 3; i++) {
      const next = keyAfter(k);
      if (k) expect(compareKeys(k, next)).toBeLessThan(0);
      keys.push(next);
      k = next;
    }
    expect(keys[0]).toBe('V');
    expect(Math.max(...keys.map((x) => x.length))).toBeLessThanOrEqual(4);
    expect(maxKey(keys)).toBe(keys[keys.length - 1]);
  });

  it('keyBefore and keyBetween never produce a key ending in 0, and refuse an inverted pair', () => {
    let lo: string | null = null;
    for (let i = 0; i < 200; i++) {
      const k = keyBefore(lo);
      expect(isValidKey(k)).toBe(true);
      if (lo) expect(compareKeys(k, lo)).toBeLessThan(0);
      lo = k;
    }
    expect(() => keyBetween('b', 'a')).toThrow();
    expect(() => keyBetween('a', 'a')).toThrow();
  });

  it('renumbering hands back short, evenly spread keys in the same order, only for keys that change', () => {
    const items = Array.from({ length: 250 }, (_, i) => ({ id: `w${i}`, z: 'V'.repeat(49) + DIGITS[(i % 61) + 1] + String(i).padStart(3, '1') }));
    items.sort((a, b) => compareKeys(a.z, b.z));
    expect(needsRenumber(items.map((x) => x.z))).toBe(true);
    const fresh = renumber(items);
    const after = items.map((x) => ({ ...x, z: fresh.get(x.id) ?? x.z }));
    expect(after.every((x) => x.z.length <= 2 && isValidKey(x.z))).toBe(true);
    expect([...after].sort((a, b) => compareKeys(a.z, b.z)).map((x) => x.id)).toEqual(items.map((x) => x.id));
    expect(needsRenumber(after.map((x) => x.z))).toBe(false);
    // Already even: nothing to change.
    expect(renumber(after).size).toBe(0);
    expect(evenKeys(0)).toEqual([]);
    expect(RENUMBER_AT).toBe(48);
  });

  it('z-index by rank, ties by id', () => {
    const r = zRanks([
      { id: 'b', z: 'V' },
      { id: 'a', z: 'V' },
      { id: 'c', z: '1' },
      { id: 'd', z: 'k' },
    ]);
    expect([...r]).toEqual([
      ['c', 1],
      ['a', 2],
      ['b', 3],
      ['d', 4],
    ]);
  });
});
