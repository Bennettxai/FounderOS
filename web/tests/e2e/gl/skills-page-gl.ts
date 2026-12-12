import { expect, type Page } from '@playwright/test';
import { skillsLive, skillsTreeFixture, withSkills, type SkillsLive } from '../mocks/skills';
import type { MockApiOptions } from '../mock-api';

/**
 * W07's GPU specs: the Skills page on the perf-gl build (test hooks on), the
 * API mocked with a W07-04 fixture. `window.__skillsTree` reads the stage.
 */
export function treeApi(n: 79 | 200 | 400, extra: { live?: SkillsLive } = {}, base: MockApiOptions = {}): MockApiOptions {
  return withSkills({ fixture: n, ...extra }, { connections: 'live', ...base });
}

export function liveFor(n: 79 | 200 | 400): SkillsLive {
  return skillsLive(skillsTreeFixture(n).payload);
}

export async function openSkillsGl(page: Page, query = ''): Promise<void> {
  await page.goto(`/skills${query}`);
  await page.waitForFunction(() => (window.__skillsTree?.counts().instances ?? 0) > 0, null, { timeout: 30_000 });
  await expect(page.getByTestId('skills-stage')).toHaveAttribute('data-hash', /.+/);
}

export const counts = (page: Page) => page.evaluate(() => window.__skillsTree!.counts());
export const setTime = (page: Page, ms: number | null) => page.evaluate((t) => window.__skillsTree!.setTime(t), ms);
export const sample = (page: Page, id: string) => page.evaluate((i) => window.__skillsTree!.sample(i), id);

/** The browser's own evaluation of an easing token at x (0..1), by the Web Animations API on a transform (no clamping). */
export function easeRef(page: Page, token: string, x: number): Promise<number> {
  return page.evaluate(
    ([v, at]) => {
      const e = getComputedStyle(document.documentElement).getPropertyValue(v).trim();
      const d = document.createElement('div');
      document.body.appendChild(d);
      const a = d.animate([{ transform: 'translateX(0px)' }, { transform: 'translateX(1000px)' }], { duration: 1000, easing: e, fill: 'both' });
      a.pause();
      a.currentTime = Math.min(1000, Math.max(0, at * 1000));
      const m = new DOMMatrix(getComputedStyle(d).transform);
      a.cancel();
      d.remove();
      return m.m41 / 1000;
    },
    [token, x] as const,
  );
}
