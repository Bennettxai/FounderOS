/**
 * Hover-only surfaces (W03-26): every `[data-slot=tooltip-trigger]` and
 * `[data-slot=hover-card-trigger]` on every route, in both modes, is hovered
 * for 700 ms and then left, under the same probes as a click:
 * - frost change 0: no widget outside the tooltip changes its frost;
 * - bounce 0: no landmark goes away and comes back;
 * - layout shift <= 0.01: a tooltip never moves the page;
 * - pixels <= 0.2 %: scored and reported (report-only until the pixel probe
 *   gates, W03-14, Q-W03-4), outside the tooltip plus 56 px, the trigger plus
 *   8 px, avatars, and the pixels that moved on their own at rest.
 * A hover changes no state, so one page serves every hover on a route: each
 * one starts at rest, with the pointer parked where nothing reacts to it.
 * Triggers are keyed the way the crawler keys them (landmark, role, name).
 * Coverage in report.json: hovered = enumerated per route.
 */
import { expect, test } from '@playwright/test';
import { enumerateTriggers, findTrigger } from './crawl';
import { MODES, atRest, open, parkingSpot } from './harness';
import { AVATAR, AVATAR_MARGIN_PX } from './probes/exclusions';
import { PIXEL_FAIL, flickerScore, grow, idleMask, maskSelector, startScreencast, type Screencast } from './probes/pixels';
import { probed, scoreRead } from './probes/score';
import { HOVER_TRIGGERS, POPUP } from './probes/selectors';
import type { Rect } from './probes/agent';
import { flakyOf, ratchet, ratchetMessage, writePart, type Finding } from './report';
import { PROBED_ROUTES, frameRepresentative, frameSkipReason, probesFrameHere } from './routes';

const PROBES = ['frost-change', 'bounce', 'layout-shift'] as const;
/** The crawler's discovery with the hover selector; hovering is never destructive, so nothing is skipped by name. */
const HOVER_ARGS = { triggers: HOVER_TRIGGERS, destructive: '(?!)' };
const DWELL_MS = 700;
const HOVER_PREFIX = '(hover) ';

for (const route of PROBED_ROUTES) {
  for (const mode of MODES) {
    test(`${route.pattern} · ${mode} · hover-only surfaces: frost change, bounce, layout shift, pixels`, async ({ page }, info) => {
      const t0 = Date.now();
      await open(page, route, { ground: mode });
      const park = await parkingSpot(page);
      await page.mouse.move(park.x, park.y);
      const triggers = await enumerateTriggers(page, HOVER_ARGS);
      const findings: Finding[] = [];
      const skipped: { key: string; reason: string }[] = [];
      const frameSkipped: { key: string; reason: string }[] = [];
      const hovered: string[] = [];
      const pixelFlags: string[] = [];
      const scores: { key: string; score: number; considered: number; frames: number; opened: boolean }[] = [];
      // pixels that move on their own at rest, once per page (W03-14's idle mask, at full speed like the hover)
      const mask = triggers.length ? await idleMask(page, 1200, 1) : null;
      const avatars = await maskSelector(page, AVATAR, AVATAR_MARGIN_PX);

      for (const t of triggers) {
        // CR30: the shared frame's hovers run once per module, on its representative route
        if (!probesFrameHere(route.pattern, t.landmark)) {
          frameSkipped.push({ key: t.key, reason: frameSkipReason(route.pattern) });
          continue;
        }
        const at = { route: route.pattern, mode, trigger: `${HOVER_PREFIX}${t.key}` };
        // the pointer is parked (the last hover left); one at-rest wait covers the last tooltip's exit and any scroll
        if (!(await findTrigger(page, t.key, HOVER_ARGS))) {
          skipped.push({ key: t.key, reason: 'not found again on the page' });
          continue;
        }
        await atRest(page, 2000);
        const box = await page.locator('[data-vis-target]').boundingBox();
        if (!box) {
          skipped.push({ key: t.key, reason: 'no box' });
          continue;
        }
        let sc: Screencast | null = null;
        let opened: Rect[] = [];
        const before = await page.evaluate((sel) => window.__vis.rects(sel), POPUP);
        const read = await probed(
          page,
          async () => {
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
            await page.waitForTimeout(DWELL_MS);
            // what the hover opened, while it is open: the pixel score leaves it out by geometry (W03-14)
            opened = await page.evaluate((sel) => window.__vis.rects(sel), POPUP);
            await page.mouse.move(park.x, park.y, { steps: 4 });
          },
          { before: async () => void (sc = await startScreencast(page, { rate: 1 })) },
        );
        const frames = sc ? await (sc as Screencast).stop() : [];
        hovered.push(t.key);
        findings.push(...scoreRead(read, at, { when: 'always' }));
        const fresh = opened.filter((r) => !before.some((b) => b.x === r.x && b.y === r.y && b.width === r.width && b.height === r.height));
        const exclude = [...fresh.map((r) => grow(r, 56)), ...read.newPopups.map((p) => grow(p.rect, 56)), grow({ x: box.x, y: box.y, width: box.width, height: box.height }, 8), ...avatars];
        const score = flickerScore(frames, { exclude, mask });
        scores.push({ key: t.key, score: Math.round(score.score * 1e5) / 1e3, considered: score.considered, frames: score.frames, opened: fresh.length > 0 });
        if (score.score > PIXEL_FAIL) pixelFlags.push(`${t.key}: ${(score.score * 100).toFixed(3)} % of the page left and came back`);
      }

      const res = ratchet(findings, { probes: [...PROBES], route: route.pattern, mode, triggers: (k) => k.startsWith(HOVER_PREFIX) });
      writePart(
        info,
        {
          route: route.pattern,
          mode,
          probes: [...PROBES],
          findings,
          known: res.known.map((f) => `${f.probe}|${f.trigger}`),
          stale: res.stale.map((k) => `${k.probe}|${k.trigger}`), flaky: flakyOf(res),
          coverage: { enumerated: triggers.length, exercised: hovered.length, skipped: [...skipped, ...frameSkipped] },
          measures: { kind: 'hover', hovered, scores, pixelFlags, frame: { representative: frameRepresentative(route.pattern), probedHere: probesFrameHere(route.pattern, 'topbar') } },
          notes: pixelFlags.length ? ['pixel flags are report only until the pixel probe gates (W03-14)'] : [],
        },
        t0,
      );
      // W03-26: hovered = enumerated, per route (the shared frame's hovers counted on their representative, CR30)
      expect(skipped, 'hover triggers found but not hovered').toEqual([]);
      expect(hovered.length + frameSkipped.length, 'hovered = enumerated').toBe(triggers.length);
      expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
    });
  }
}

