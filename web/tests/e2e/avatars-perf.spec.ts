import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from './fixtures';
import { team } from './agents-fixtures';

/**
 * W05-06 (perf project, rAF uncapped): a 60-agent roster holds 60 fps while
 * scrolling, has no long task over 50 ms, and makes 0 React commits over 5 s
 * idle. At most 40 idle loops run at once, off-screen avatars pause, and so
 * does a hidden tab. Numbers go to test-results/avatars-perf.json.
 */
const SIXTY = Array.from({ length: 59 }, (_, i) => ({ id: `agent-p${i}`, slug: `p${i}`, name: `Agent ${i + 1}`, role: 'Perf seat', department_id: i % 2 ? 'dept-growth' : 'dept-ops' }));
test.use({ apiOptions: team({ agents: SIXTY }), viewport: { width: 1440, height: 900 } });
test.describe.configure({ mode: 'serial' });
const results: Record<string, number> = {};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__commits = 0;
    w.__long = [] as number[];
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: () => {
        w.__commits = (w.__commits as number) + 1;
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      checkDCE: () => {},
      on: () => {},
      off: () => {},
      emit: () => {},
      sub: () => () => {},
    };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.duration > 50) (w.__long as number[]).push(e.duration);
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // longtask is Chromium only
    }
  });
  await page.goto('/agents');
  await expect(page.getByTestId('agent-card')).toHaveCount(60);
  await page.waitForTimeout(1500);
});

test('0 React commits over 5 s idle, with at most 40 idle loops', async ({ page }) => {
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__commits = 0));
  await page.waitForTimeout(5000);
  results.idleCommits = await page.evaluate(() => (window as unknown as Record<string, number>).__commits);
  expect(results.idleCommits).toBe(0);
  const loops = await page.evaluate(() => ({
    on: document.querySelectorAll('[data-agent-avatar][data-loop="on"][data-state="idle"]:not([data-offscreen])').length,
    hold: document.querySelectorAll('[data-agent-avatar][data-loop="hold"]').length,
    off: document.querySelectorAll('[data-agent-avatar][data-offscreen]').length,
  }));
  results.idleLoopsOn = loops.on;
  results.offscreen = loops.off;
  expect(loops.on).toBeLessThanOrEqual(40);
  expect(loops.on).toBeGreaterThan(0);
  expect(loops.off).toBeGreaterThan(0);
  // Off-screen avatars run nothing.
  const offRunning = await page.evaluate(() => {
    let n = 0;
    for (const el of document.querySelectorAll('[data-agent-avatar][data-offscreen]')) n += el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length;
    return n;
  });
  expect(offRunning).toBe(0);
});

test('a hidden tab pauses every avatar', async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('html')).toHaveAttribute('data-av-hidden', '');
  const running = await page.evaluate(() => {
    let n = 0;
    for (const el of document.querySelectorAll('[data-agent-avatar]')) n += el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length;
    return n;
  });
  expect(running).toBe(0);
});

test('scrolling the roster holds 60 fps with no long task over 50 ms', async ({ page }) => {
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__long = []));
  const fps = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const ts: number[] = [];
        const start = performance.now();
        const step = (t: number) => {
          ts.push(t);
          window.scrollBy(0, 24);
          document.querySelector('main')?.scrollBy?.(0, 24);
          for (const el of document.querySelectorAll('[data-slot="page-body"], [data-scroll-root]')) (el as HTMLElement).scrollBy(0, 24);
          if (t - start < 3000) requestAnimationFrame(step);
          else resolve(((ts.length - 1) * 1000) / (ts[ts.length - 1]! - ts[0]!));
        };
        requestAnimationFrame(step);
      }),
  );
  results.scrollFps = Math.round(fps);
  results.scrolledPx = await page.evaluate(() => Math.round(window.scrollY + (document.scrollingElement?.scrollTop ?? 0)));
  expect(results.scrolledPx, 'the roster scrolled').toBeGreaterThan(200);
  results.longTasks = await page.evaluate(() => (window as unknown as Record<string, number[]>).__long.length);
  expect(fps).toBeGreaterThanOrEqual(60);
  expect(results.longTasks).toBe(0);
});

test.afterAll(() => {
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/avatars-perf.json', JSON.stringify(results, null, 2));
});
