import { expect, type Page } from '@playwright/test';
import { brainFocus } from '../../src/graph/layout/brain-focus';
import { brainRadial, departmentsOf } from '../../src/graph/layout/brain-radial';
import type { GraphPayload } from '../../src/graph/types';
import { BRAIN_530 } from './mocks/brain';

/**
 * Helpers for the Brain page's specs (W06). The layouts are pure and
 * deterministic, so a spec finds a node's place on screen by laying out the
 * same payload at the graph layer's size, exactly as the page does; no test
 * hook is needed in the dev build.
 */

/**
 * Open a Brain route and wait until the entrance has settled: the stage drops its loading mark then
 * (b8f0052), 1.2 s before the ask pill starts typing, so a spec doesn't wait on the typing too.
 */
export async function openBrain(page: Page, path = '/brain'): Promise<void> {
  await page.goto(path);
  await expect(page.locator('[data-kg-canvas]')).toBeAttached({ timeout: 15_000 });
  await expect(page.getByTestId('kg-stage')).not.toHaveAttribute('data-state', 'loading', { timeout: 15_000 });
}

/** The graph layer's box (the engine's host: the stage less the ask pill's band). */
export async function layerBox(page: Page): Promise<{ x: number; y: number; w: number; h: number }> {
  const b = await page.locator('[data-kg-part="graph"]').boundingBox();
  if (!b) throw new Error('no graph layer');
  return { x: b.x, y: b.y, w: b.width, h: b.height };
}

/** Where a node sits at rest, in client coordinates. */
export async function restPoint(page: Page, id: string, payload: GraphPayload = BRAIN_530): Promise<{ x: number; y: number; r: number }> {
  const box = await layerBox(page);
  const l = brainRadial(payload, { w: box.w, h: box.h });
  const n = l.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`${id} is not drawn at rest`);
  return { x: box.x + n.x, y: box.y + n.y, r: n.r };
}

/** Where a node sits with department `index` focused (from rest), in client coordinates. */
export async function focusPoint(page: Page, index: number, id: string, payload: GraphPayload = BRAIN_530): Promise<{ x: number; y: number }> {
  const box = await layerBox(page);
  const rest = brainRadial(payload, { w: box.w, h: box.h });
  const f = brainFocus({ payload, rest, index, prevRotation: 0 });
  const p = f.poses.get(id);
  if (!p) throw new Error(`${id} has no focus pose`);
  return { x: box.x + p.x, y: box.y + p.y };
}

export const departments = (payload: GraphPayload = BRAIN_530) => departmentsOf(payload);

/** A department's node by its label. */
export function dept(label: string, payload: GraphPayload = BRAIN_530) {
  const d = departmentsOf(payload).find((x) => x.label === label);
  if (!d) throw new Error(`no department ${label}`);
  return d;
}

/** The first drawn node of a kind in a department at rest. */
export async function firstOf(page: Page, kind: 'agent' | 'skill' | 'file' | 'more', deptLabel: string, payload: GraphPayload = BRAIN_530) {
  const box = await layerBox(page);
  const l = brainRadial(payload, { w: box.w, h: box.h });
  const di = l.seats.findIndex((s) => s.name === deptLabel);
  const n = l.nodes.find((x) => x.kind === kind && x.dept === di);
  if (!n) throw new Error(`no ${kind} in ${deptLabel}`);
  return { id: n.id, label: n.label, x: box.x + n.x, y: box.y + n.y };
}
