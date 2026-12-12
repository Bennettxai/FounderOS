import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { instrument, longTasks, requireChrome, resetLong, waitMs } from './gl-helpers';
import { openBrainGl, pageApi } from './brain-page-gl';

/**
 * W06-39 (the entrance), W06-41 (the live-update pulses) and W06-42 (hover,
 * focus, core open, detail card and scroll timings), stepping the frozen
 * clock (?kgTime) through the marks of W06 §6.4 and reading each node's
 * alpha and scale from the engine's CPU mirror (the shaders' formula).
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off' });

type Pose = { x: number; y: number; s: number; a: number };
const pose = (page: Page, id: string) => page.evaluate((i) => window.__kgBrain!.pose(i), id) as Promise<Pose>;
const at = (page: Page, ms: number) => page.evaluate((t) => window.__kgBrain!.setTime(t), ms);
const ids = (page: Page, kind: string) => page.evaluate((k) => window.__kgBrain!.ids(k), kind);

test.describe('W06-39 the entrance', () => {
  test.use({ apiOptions: pageApi('brain-530') });

  test('each ring arrives on its mark (§6.4) and everything settles by 1,500 ms; a repeat visit crossfades in 300 ms', async ({ page }) => {
    await openBrainGl(page, '?kgTime=0');
    const seats = await ids(page, 'seat');
    const agents = (await ids(page, 'agent')).slice(0, 6);
    const skills = (await ids(page, 'skill')).slice(0, 6);
    const files = (await ids(page, 'file')).slice(0, 6);
    // t0: the orb's nucleus materialises from 0.92; nothing else has started.
    await at(page, 0);
    expect((await pose(page, 'core')).s).toBeCloseTo(0.92, 2);
    expect((await pose(page, 'core')).a).toBeCloseTo(0, 2);
    for (const id of [...seats, ...agents, ...skills, ...files]) expect((await pose(page, id)).a, `${id} at 0`).toBeLessThanOrEqual(0.02);
    // The nucleus by 420 ms (--dur-arrive).
    await at(page, 420);
    expect((await pose(page, 'core')).s).toBeCloseTo(1, 2);
    expect((await pose(page, 'core')).a).toBeCloseTo(1, 2);
    // Seats pop clockwise from +160 ms, 40 ms apart, capped at 300 ms.
    await at(page, 159);
    for (const id of seats) expect((await pose(page, id)).a, `${id} before +160`).toBeLessThanOrEqual(0.02);
    await at(page, 160 + 40 + 1);
    expect((await pose(page, seats[0])).a).toBeGreaterThan(0.02);
    expect((await pose(page, seats[7])).a).toBeLessThanOrEqual(0.02);
    // Agents from +360 ms, skills from +520 ms, files from +680 ms (scaling up from 0.6).
    await at(page, 359);
    for (const id of agents) expect((await pose(page, id)).a, `${id} before +360`).toBeLessThanOrEqual(0.02);
    await at(page, 519);
    for (const id of skills) expect((await pose(page, id)).a, `${id} before +520`).toBeLessThanOrEqual(0.02);
    await at(page, 679);
    for (const id of files) expect((await pose(page, id)).a, `${id} before +680`).toBeLessThanOrEqual(0.02);
    await at(page, 681);
    for (const id of files) expect((await pose(page, id)).s, `${id} starts at 0.6`).toBeCloseTo(0.6, 1);
    // Settled by 1,500 ms: every node at its rest alpha and scale 1.
    await at(page, 1500);
    for (const id of seats) expect((await pose(page, id)).a).toBeCloseTo(0.95, 2);
    for (const id of agents) expect((await pose(page, id)).a).toBeCloseTo(1, 2);
    for (const id of skills) expect((await pose(page, id)).a).toBeCloseTo(1, 2);
    for (const id of [...seats, ...agents, ...skills, ...files]) expect((await pose(page, id)).s, id).toBeCloseTo(1, 2);
    // A repeat visit in the same session: no entrance, a 300 ms crossfade of the stage.
    await page.reload();
    await page.waitForFunction(() => window.__kgBrain?.ready, null, { timeout: 30_000 });
    await expect(page.locator('[data-kg-part="graph"]')).toHaveAttribute('data-arrival', 'fade');
    expect(await page.locator('[data-kg-canvas]').evaluate((c) => [getComputedStyle(c).animationName, getComputedStyle(c).animationDuration])).toEqual(['brain-fade-in', '0.3s']);
    expect((await pose(page, agents[0])).a).toBeCloseTo(1, 2);
  });
});

test.describe('W06-41 the live-update pulses', () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const events = Array.from({ length: 15 }, (_, k) => ({ items: [{ id: `kp:new-${k}`, department_id: k % 3 ? 'cf3da547-0000-4000-8000-d5f4fbf0f157' : null, title: `New note ${k}` }], total_new: 1 }));
  test.use({ apiOptions: pageApi('brain-530', { learnedEvents: { gate, events } }) });

  test('15 brain.learned events: at most 3 sparks at once, the count line ends 15 higher, 0 long tasks', async ({ page }) => {
    await instrument(page);
    await openBrainGl(page);
    const files = page.getByTestId('brain-orb-files');
    const before = Number(await files.getAttribute('data-value'));
    await resetLong(page);
    await page.evaluate(() => window.__kgStats!.reset());
    release();
    await expect.poll(() => page.evaluate(() => window.__kgStats!.sparksFired), { timeout: 10_000 }).toBe(15);
    const p = await page.evaluate(() => window.__kgBrain!.pulses());
    expect(p.maxRunning).toBeLessThanOrEqual(3);
    expect(await page.evaluate(() => window.__kgStats!.sparksMax)).toBeLessThanOrEqual(3);
    expect(p.collapsed).toBe(0);
    await expect(files).toHaveAttribute('data-value', String(before + 15));
    // The graph's refetch lands on the same figure (the Go refresh counted them too).
    await waitMs(page, 1200);
    await expect(files).toHaveAttribute('data-value', String(before + 15));
    await expect(page.getByTestId('brain-orb-state')).toContainText(`${(before + 15).toLocaleString('en-US')} files`);
    expect(await longTasks(page)).toEqual([]);
  });
});

test.describe('W06-42 transitions', () => {
  test.use({ apiOptions: pageApi('brain-530') });

  test('hover: lift 1 to 1.35 in --dur-lift (180 ms), the rest to 0.25 in --dur-colour (150 ms)', async ({ page }) => {
    await openBrainGl(page, '?kgTime=5000');
    const [a, b] = (await ids(page, 'agent')).slice(0, 2);
    const far = (await ids(page, 'agent')).at(-1)!;
    await page.evaluate((id) => window.__kgBrain!.hover(id), a);
    const h = (id: string) => page.evaluate((i) => window.__kgBrain!.hoverOf(i)!, id);
    expect((await h(a)).lift).toBeCloseTo(1, 2);
    await at(page, 5075);
    const mid = await h(far);
    expect(mid.alpha).toBeGreaterThan(0.25);
    expect(mid.alpha).toBeLessThan(1);
    await at(page, 5150);
    expect((await h(far)).alpha).toBeCloseTo(0.25, 2);
    await at(page, 5180);
    expect((await h(a)).lift).toBeCloseTo(1.35, 1);
    expect((await h(b)).lift).toBeCloseTo(1, 2);
  });

  test('focus: the wheel turns in --kg-dur-turn (720 ms) with ring delays 0, 60, 120 and 180 ms; unfocus in 600 ms', async ({ page }) => {
    await openBrainGl(page, '?kgTime=5000');
    const seat = (await ids(page, 'seat'))[2];
    const startSeat = await pose(page, seat);
    await page.evaluate(() => window.__kgBrain!.focus(2));
    const endSeat = await page.evaluate((id) => {
      const p = window.__kgBrain!.nodeAt(id)!;
      const r = window.__kgBrain!.stageRect();
      return { x: p.x - r.x - r.w / 2, y: p.y - r.y - r.h / 2 };
    }, seat);
    await at(page, 5000 + 360);
    const mid = await pose(page, seat);
    expect(Math.hypot(mid.x - endSeat.x, mid.y - endSeat.y)).toBeGreaterThan(2);
    await at(page, 5000 + 720);
    const end = await pose(page, seat);
    expect(Math.hypot(end.x - endSeat.x, end.y - endSeat.y)).toBeLessThan(0.5);
    expect(Math.hypot(startSeat.x - endSeat.x, startSeat.y - endSeat.y)).toBeGreaterThan(20);
    // The files ring lands last: 180 ms after the seat.
    const file = (await ids(page, 'file'))[0];
    if (file) {
      await at(page, 5000 + 720 + 180);
      const f = await pose(page, file);
      await at(page, 5000 + 720 + 179);
      expect(Math.abs((await pose(page, file)).a - f.a) + Math.abs((await pose(page, file)).x - f.x)).toBeLessThan(2);
    }
    // Labels arrive after 450 ms.
    await expect.poll(() => page.locator('.brain-label[data-kind="agent"]').count(), { timeout: 3000 }).toBeGreaterThan(0);
    await page.evaluate(() => window.__kgBrain!.home());
    const homeAt = 5000 + 720 + 180;
    await at(page, homeAt + 599);
    const nearly = await pose(page, seat);
    await at(page, homeAt + 600);
    const home = await pose(page, seat);
    expect(Math.hypot(home.x - startSeat.x, home.y - startSeat.y)).toBeLessThan(0.5);
    expect(Math.hypot(nearly.x - startSeat.x, nearly.y - startSeat.y)).toBeLessThan(5);
  });

  test('core open: pages fly out in --dur-page (560 ms) delayed by distance (0 to 240 ms), folders at +400 ms; close in 420 ms', async ({ page }) => {
    await openBrainGl(page, '?kgTime=5000');
    await page.waitForFunction(() => window.__kgBrain!.coreLoaded(), null, { timeout: 15_000 });
    await page.evaluate(() => window.__kgBrain!.openCore());
    expect(await page.evaluate(() => window.__kgBrain!.mode())).toBe('core');
    await at(page, 5000 + 560 + 240);
    const pages = (await ids(page, 'page')).slice(0, 40);
    expect(pages.length).toBeGreaterThan(0);
    for (const id of pages) expect((await pose(page, id)).a, id).toBeCloseTo(0.8, 2);
    await at(page, 5000 + 399);
    for (const id of (await ids(page, 'pageFolder')).slice(0, 4)) expect((await pose(page, id)).a, `${id} before +400`).toBeLessThanOrEqual(0.02);
    await at(page, 5000 + 400 + 560);
    for (const id of (await ids(page, 'pageFolder')).slice(0, 4)) expect((await pose(page, id)).a).toBeCloseTo(0.9, 2);
    // The org layer dims to 0.06.
    expect((await pose(page, (await ids(page, 'agent'))[0] ?? 'core')).a).toBeLessThanOrEqual(0.07);
    // The orb grows to 0.9R (radius) over the same 560 ms.
    const orb = await page.getByTestId('brain-orb').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
    expect(orb).toBeCloseTo(4.5, 1);
    await page.evaluate(() => window.__kgBrain!.home());
    await at(page, 5000 + 960 + 420);
    expect((await pose(page, pages[0])).a).toBeCloseTo(0, 2);
  });

  test('the detail card docks from the right in --dur-arrive (420 ms) on --ease-drawer; the scroll exit is scroll-linked', async ({ page }) => {
    await openBrainGl(page);
    const agent = (await ids(page, 'agent'))[0];
    const p = (await page.evaluate((id) => window.__kgBrain!.nodeAt(id), agent))!;
    await page.mouse.click(p.x, p.y);
    const card = page.getByTestId('brain-card');
    await expect(card).toBeVisible();
    const anim = await card.evaluate((el) => {
      const cs = getComputedStyle(el);
      const root = getComputedStyle(document.documentElement);
      return { name: cs.animationName, dur: cs.animationDuration, ease: cs.animationTimingFunction, drawer: root.getPropertyValue('--ease-drawer').trim() };
    });
    expect(anim.name).toBe('brain-card-in');
    expect(anim.dur).toBe('0.42s');
    // The same curve: linear() serialises with its stops' positions, so compare the outputs.
    const outs = (v: string) => v.replace(/^linear\(|\)$/g, '').split(',').map((p) => Number(p.trim().split(/\s+/)[0]).toFixed(4));
    expect(anim.ease.startsWith('linear(') || anim.ease.startsWith('cubic-bezier(')).toBe(true);
    expect(outs(anim.ease)).toEqual(outs(anim.drawer));
    const layer = page.locator('[data-kg-part="graph"]');
    expect(await layer.evaluate((el) => [getComputedStyle(el).animationName, getComputedStyle(el).getPropertyValue('animation-timeline')])).toEqual(['brain-scroll-exit', '--brain-stage']);
  });
});
