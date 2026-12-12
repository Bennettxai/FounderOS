import { describe, expect, it } from 'vitest';
import vectors from './vectors.json';
import { defaultAvatar, fnv1a32, motionSeed, resolveAvatar } from './default';

/** W05-10: the default mapping, on the vectors Go checks too (TestDefaultAvatarVectors). */
describe('default avatar', () => {
  it('matches every shared vector', () => {
    expect(vectors.vectors.length).toBeGreaterThan(20);
    for (const v of vectors.vectors) {
      if (v.fnv1a32 !== null) expect(fnv1a32(v.id.toLowerCase()), v.id).toBe(v.fnv1a32);
      const d = defaultAvatar(v.id, v.builtin_key);
      expect({ id: v.id, character: d.character, palette: d.palette }).toEqual({ id: v.id, character: v.character, palette: v.palette });
      expect(d.accessory).toBeNull();
      expect(d.chosen).toBe(false);
    }
  });

  it('is stable and case-insensitive on the id', () => {
    const id = '3f2b8c1e-9a4d-4e57-b1c2-7d8e9f0a1b2c';
    expect(defaultAvatar(id)).toEqual(defaultAvatar(id));
    expect(defaultAvatar(id.toUpperCase())).toEqual(defaultAvatar(id));
  });

  it('covers every character over a few hundred ids', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) seen.add(defaultAvatar(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).character);
    expect(seen.size).toBe(12);
  });

  it("draws the server's choice, and falls back to the default for one this build doesn't know", () => {
    const id = 'agent-ada';
    expect(resolveAvatar({ id, avatar: { character: 'ember', palette: 'cat-9', accessory: 'cap', chosen: true, catalog_version: 1 } })).toMatchObject({ character: 'ember', palette: 'cat-9', accessory: 'cap', chosen: true });
    expect(resolveAvatar({ id, avatar: { character: 'dragon', palette: 'cat-9', accessory: null, chosen: true, catalog_version: 9 } })).toEqual(defaultAvatar(id));
    expect(resolveAvatar({ id, avatar: null })).toEqual(defaultAvatar(id));
    expect(resolveAvatar({ id: 'x', builtin_key: 'conductor' }).character).toBe('orbit');
    // An accessory that doesn't fit is dropped, never drawn wrong.
    expect(resolveAvatar({ id, avatar: { character: 'nova', palette: 'cat-7', accessory: 'glasses', chosen: true, catalog_version: 1 } }).accessory).toBeNull();
  });

  it('offsets blinks per agent within 3 to 6 s', () => {
    const phases = new Set<number>();
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const s = motionSeed(id);
      phases.add(s.phase);
      expect(s.phase).toBeGreaterThanOrEqual(0);
      expect(s.phase).toBeLessThan(1);
      expect(2.4 * s.blink).toBeGreaterThanOrEqual(3);
      expect(2.4 * s.blink).toBeLessThanOrEqual(6.01);
    }
    expect(phases.size).toBeGreaterThan(3);
  });
});
