// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { brainRadial } from '../layout/brain-radial';
import { brainScene, restPose } from './brain-scene';
import { KIND } from './model';

/** W06-36's scene half: below 600 px the canopy file band is hidden; above it, files show. */
const payload = JSON.parse(readFileSync(fileURLToPath(new URL('../../../tests/fixtures/graph/brain-530.json', import.meta.url)), 'utf8')) as GraphPayload;

describe('the rest pose', () => {
  it('hides the canopy files on a phone and shows them on a desktop', () => {
    for (const [size, shown] of [
      [{ w: 390, h: 704 }, false],
      [{ w: 430, h: 792 }, false],
      [{ w: 1440, h: 760 }, true],
    ] as const) {
      const scene = brainScene(brainRadial(payload, size));
      const pose = restPose(scene);
      const files = [...scene.kind.keys()].filter((i) => scene.kind[i] === KIND.file);
      expect(files.length, `${size.w}`).toBeGreaterThan(0);
      for (const i of files) expect(pose.a[i] > 0, `${size.w}: ${scene.spec.nodes[i].id}`).toBe(shown);
      // Seats and agents always show.
      expect([...scene.kind.keys()].filter((i) => scene.kind[i] === KIND.seat).every((i) => pose.a[i] > 0)).toBe(true);
    }
  });
});
