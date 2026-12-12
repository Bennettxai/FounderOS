import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skillsHierarchy } from '@/graph/layout/skills-group';
import { restTreePose, skillsRadial } from '@/graph/layout/skills-radial';
import { skillsColumns } from '@/graph/layout/skills-columns';
import { REPLAY, frameAt, replayItems, replayLength, replayRange, replayVisible, unionPayload, type Timeline } from './replay';
import { skillsScene } from './scene';
import type { GraphPayload } from '@/graph/types';

const load = (n: number) => JSON.parse(readFileSync(join(__dirname, `../../../../tests/fixtures/skills/skills-tree-${n}.json`), 'utf8')) as { payload: GraphPayload; timeline: Timeline };

describe('"Watch it grow" (W07-11)', () => {
  const f = load(79);
  const items = replayItems(f.timeline);
  const range = replayRange(items, Date.parse(f.timeline.now));

  it('the frame at time t shows exactly the skills with appeared_at <= t < archived_at', () => {
    const archived = f.timeline.items.filter((i) => i.archived_at);
    expect(archived.length).toBeGreaterThan(0);
    for (let k = 0; k <= 40; k++) {
      const t = range.start + ((range.end - range.start) * k) / 40;
      const want = new Set(f.timeline.items.filter((i) => Date.parse(i.appeared_at) <= t && (i.archived_at === null || t < Date.parse(i.archived_at))).map((i) => i.slug));
      expect(frameAt(items, t)).toEqual(want);
    }
    // At an archived skill's own archive time it is gone; a moment before, it shows.
    const a = archived[0];
    expect(frameAt(items, Date.parse(a.archived_at!)).has(a.slug)).toBe(false);
    expect(frameAt(items, Date.parse(a.archived_at!) - 1).has(a.slug)).toBe(true);
  });

  it('the union layout never moves a visible node during play', () => {
    const union = unionPayload(items, f.payload);
    for (const lay of [skillsRadial, skillsColumns]) {
      const l = lay(skillsHierarchy(union, 'domain'), { w: 1144, h: 540 });
      const scene = skillsScene(skillsHierarchy(union, 'domain'), l);
      const pose = restTreePose(l);
      // Every timeline skill has its own leaf, archived ones included.
      expect(scene.leaf.filter(Boolean).length).toBe(items.length);
      const seen = new Map<number, [number, number]>();
      for (let k = 0; k <= 60; k++) {
        const t = range.start + ((range.end - range.start) * k) / 60;
        const shown = frameAt(items, t);
        const on = replayVisible(scene, shown);
        // Leaves on screen are exactly the frame's skills.
        const leaves = new Set(scene.leaf.filter((lf, i) => lf && on[i]).map((lf) => lf!.slug));
        expect(leaves).toEqual(shown);
        for (let i = 0; i < on.length; i++) {
          if (!on[i]) continue;
          const at = seen.get(i);
          if (at) expect([pose.x[i], pose.y[i]]).toEqual(at);
          else seen.set(i, [pose.x[i], pose.y[i]]);
        }
      }
    }
  });

  it('the length follows §5.7: clamp(skills x 150 ms, 6 s, 40 s), divided by the speed', () => {
    expect(replayLength(10)).toBe(6000);
    expect(replayLength(79)).toBe(79 * 150);
    expect(replayLength(81)).toBe(12150);
    expect(replayLength(400)).toBe(40000);
    for (const speed of [1, 2, 4]) expect(replayLength(items.length) / speed).toBe((items.length * REPLAY.perSkill) / speed);
    expect(REPLAY.minDur).toBe(120);
    expect(REPLAY.scrubHz).toBe(10);
  });
});
