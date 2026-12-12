import { expect, type Page } from '@playwright/test';
import { skillsHierarchy } from '../../src/graph/layout/skills-group';
import { focusTreePose, skillsRadial } from '../../src/graph/layout/skills-radial';
import type { GraphPayload } from '../../src/graph/types';
import { skillsTreeFixture } from './mocks/skills';

export { TREE } from './skills-tree-seed';

// ---- W07: the tree on the engine ----

/** W07-04's 79-skill tree (the GladOS capture's domains). */
export const FX79: GraphPayload = skillsTreeFixture(79).payload;

/** Open /skills and wait for the engine's first scene. */
export async function openTree(page: Page, path = '/skills'): Promise<void> {
  await page.goto(path);
  await expect(page.locator('[data-kg-canvas]')).toBeAttached({ timeout: 15_000 });
  await expect(page.getByTestId('skills-stage')).toHaveAttribute('data-hash', /.+/, { timeout: 15_000 });
}

export async function hostBox(page: Page): Promise<{ x: number; y: number; w: number; h: number }> {
  const b = await page.getByTestId('skills-stage').boundingBox();
  if (!b) throw new Error('no tree stage');
  return { x: b.x, y: b.y, w: b.width, h: b.height };
}

/**
 * Where a tree node sits on screen (client px), from the same pure layout the
 * page draws. The scene leans up to 6 px toward the pointer, so the point is
 * solved with the lean included (`lean: false` under reduced motion).
 */
export async function treePoint(page: Page, id: string, opts: { payload?: GraphPayload; focus?: number; isolate?: number; lean?: boolean } = {}): Promise<{ x: number; y: number }> {
  const box = await hostBox(page);
  const l = skillsRadial(skillsHierarchy(opts.payload ?? FX79, 'domain'), { w: box.w, h: box.h });
  const i = l.index.get(id);
  if (i === undefined) throw new Error(`${id} is not in the tree`);
  let x = l.nodes[i].x;
  let y = l.nodes[i].y;
  if (opts.focus !== undefined) {
    const p = focusTreePose(l, opts.focus, opts.isolate ?? -1);
    x = p.x[i];
    y = p.y[i];
  }
  let px = box.x + x;
  let py = box.y + y;
  if (opts.lean !== false) {
    // The lean layer's offset is 12 * (pointer share - 0.5), solved by iteration.
    for (let k = 0; k < 4; k++) {
      px = box.x + x + 12 * ((px - box.x) / box.w - 0.5);
      py = box.y + y + 12 * ((py - box.y) / box.h - 0.5);
    }
  }
  return { x: px, y: py };
}

/** The seat index of a domain in the 79 tree (domains by count, then name). */
export function seatOf(domain: string, payload: GraphPayload = FX79): number {
  return skillsHierarchy(payload, 'domain').seats.findIndex((s) => s.key === domain);
}

/** A leaf of the 79 tree: the first skill of the first group of a domain. */
export function firstLeaf(domain: string, payload: GraphPayload = FX79) {
  const h = skillsHierarchy(payload, 'domain');
  const s = h.seats.find((x) => x.key === domain)!;
  const g = s.groups[0];
  return { seat: h.seats.indexOf(s), group: 0, groupName: g.name, groupId: g.id, leaf: g.leaves[0], seatId: s.id };
}
