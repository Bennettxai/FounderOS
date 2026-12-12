import type { Page } from '@playwright/test';
import type { CanvasEngine } from '../../../src/canvas';
import type * as CanvasApi from '../../../src/canvas/index';
import { expect, waitForScreen } from '../fixtures';
import type { MockApi } from '../mock-api';
import { E2E_SPACE, withCanvas, type CanvasMockOptions } from '../mocks/canvas';

/**
 * Shared by the engine's e2e specs (C-10 to C-31, C-60). They run in the
 * chromium project on the dev server with C's canvas mock
 * (tests/e2e/mocks/canvas.ts): /work opens the member's default space with
 * the windows a spec seeds, and every ops request is recorded.
 *
 * Probes, all page-side and installed before the app loads:
 * - React commits inside the canvas, counted by the stage's Profiler (test
 *   builds; the probe turns it on), and every commit in the page through
 *   React's DevTools hook;
 * - iframe `load` events, by the iframe element;
 * - a MutationObserver on the canvas world that counts `childList` changes
 *   of `[data-window]` nodes (a move is a removal and an insert).
 *
 * The engine itself is reached the way the app reaches it: the dev server
 * serves `/src/canvas/index.ts`, the same module instance the Work page
 * imported, so `activeEngine()` is the engine on screen.
 */

let n = 0;
/** A K1 window for the mock's space. Ids sort in creation order. */
export function win(p: { kind?: string; x: number; y: number; w?: number; h?: number; title?: string; props?: Record<string, unknown>; z?: string; locked?: boolean; state?: string; ref?: { type: string; id: string } | null; id?: string; group_id?: string | null }) {
  n++;
  const id = p.id ?? `01900000-0000-7000-8000-${String(0xc0000 + n).padStart(12, '0')}`;
  return {
    id,
    space_id: E2E_SPACE,
    kind: p.kind ?? 'notes',
    ref: p.ref ?? null,
    rect: { x: p.x, y: p.y, w: p.w ?? 400, h: p.h ?? 300 },
    z: p.z ?? `V${String(n).padStart(4, '1')}`,
    state: p.state ?? 'normal',
    group_id: p.group_id ?? null,
    title: p.title ?? `Window ${n}`,
    locked: p.locked ?? false,
    props: p.props ?? {},
    version: 1,
  };
}

export const canvas = (c: CanvasMockOptions) => withCanvas(c);

/** Install the page-side probes; call before page.goto. */
export async function probes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__commits = 0;
    // The stage's Profiler (test builds): commits that render anything inside the canvas.
    w.__fosCanvasProfile = true;
    w.__fosCanvasCommits = 0;
    w.__iframeLoads = 0;
    w.__moves = 0;
    const renderers = new Map<number, unknown>();
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers,
      supportsFiber: true,
      isDisabled: false,
      inject(r: unknown) {
        const id = renderers.size + 1;
        renderers.set(id, r);
        return id;
      },
      onCommitFiberRoot() {
        w.__commits = (w.__commits as number) + 1;
      },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      checkDCE() {},
    };
    document.addEventListener(
      'load',
      (e) => {
        if ((e.target as Element | null)?.tagName === 'IFRAME') w.__iframeLoads = (w.__iframeLoads as number) + 1;
      },
      true,
    );
    const watch = () => {
      const world = document.querySelector('[data-canvas-world]');
      if (!world) return false;
      new MutationObserver((records) => {
        for (const r of records)
          for (const node of [...r.addedNodes, ...r.removedNodes]) if (node instanceof Element && node.matches('[data-window]')) w.__moves = (w.__moves as number) + 1;
      }).observe(world, { childList: true, subtree: true });
      return true;
    };
    const poll = () => {
      if (!watch()) requestAnimationFrame(poll);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', poll);
    else poll();
  });
}

/** Commits that rendered anything inside the canvas stage (its Profiler). */
export const commits = (page: Page) => page.evaluate(() => (window as unknown as { __fosCanvasCommits: number }).__fosCanvasCommits);
/** Every React commit in the page (DevTools hook), stricter and noisier: the app's chrome counts too. */
export const pageCommits = (page: Page) => page.evaluate(() => (window as unknown as { __commits: number }).__commits);
export const iframeLoads = (page: Page) => page.evaluate(() => (window as unknown as { __iframeLoads: number }).__iframeLoads);
export const domMoves = (page: Page) => page.evaluate(() => (window as unknown as { __moves: number }).__moves);

/** POST /canvas/{space}/ops requests so far. */
export const opsRequests = (api: MockApi) => api.calls.filter((c) => c.method === 'POST' && c.url.pathname === `/api/v1/fos/canvas/${E2E_SPACE}/ops`);
/** Every op the client sent, in order. */
export const sentOps = (api: MockApi) => opsRequests(api).flatMap((c) => (c.body as { ops: Array<Record<string, unknown>> }).ops);

/** Open /work and wait for the stage and `count` windows on it. */
export async function openWork(page: Page, count?: number, query = ''): Promise<void> {
  await page.goto(`/work${query}`);
  await waitForScreen(page);
  await expect(page.locator('[data-canvas-stage]')).toBeVisible();
  if (count !== undefined) await expect(page.locator('[data-window]:not([hidden])')).toHaveCount(count);
  // The camera loop writes the world once on mount: wait for it, then for two frames.
  await page.waitForFunction(() => !!document.querySelector<HTMLElement>('[data-canvas-world]')?.style.transform);
  await loadCanvasApi(page);
  await frames(page, 2);
}

/** Wait for n animation frames in the page. */
export const frames = (page: Page, count = 1) =>
  page.evaluate(
    (k) =>
      new Promise<void>((resolve) => {
        let i = 0;
        const step = () => (++i >= k ? resolve() : requestAnimationFrame(step));
        requestAnimationFrame(step);
      }),
    count,
  );

declare global {
  interface Window {
    /** C's public client API, the module instance the Work page imported (dev server only). */
    __fosCanvas: typeof CanvasApi;
    /** The engine on screen. */
    __eng(): CanvasEngine;
  }
}

/**
 * Load C's public API into the page as `window.__fosCanvas` and
 * `window.__eng()`. The dev server serves `/src/canvas/index.ts`, the module
 * the app imported, so this is the engine on screen. (The CSP has no
 * unsafe-eval, so specs pass plain functions to page.evaluate, which reach
 * the page through the DevTools protocol.)
 */
export async function loadCanvasApi(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const src = '/src/canvas/index.ts';
    window.__fosCanvas = (await import(/* @vite-ignore */ src)) as Window['__fosCanvas'];
    window.__eng = () => window.__fosCanvas.activeEngine()!;
  });
}

/** Run a function in the page (it reaches the engine through `window.__eng()`). */
export const withEngine = <T, A = undefined>(page: Page, fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T> => page.evaluate(fn as never, arg as never) as Promise<T>;

/** The camera on screen. */
export const camera = (page: Page) => page.evaluate(() => window.__eng().camera.get() as { x: number; y: number; zoom: number });

/** A window's box on screen (client px). */
export async function box(page: Page, id: string) {
  const b = await page.locator(`[data-window-id="${id}"]`).boundingBox();
  if (!b) throw new Error(`window ${id} has no box`);
  return b;
}

/** The engine's record of a window. */
export const engineWindow = (page: Page, id: string) => page.evaluate((wid) => window.__eng().getWindow(wid)!, id);

/** The stage's box on screen. */
export async function stageBox(page: Page) {
  const b = await page.locator('[data-canvas-stage]').boundingBox();
  if (!b) throw new Error('no stage');
  return b;
}

/** Drag with the mouse in `steps` moves, one per frame. */
export async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps = 20, opts: { modifiers?: string[] } = {}) {
  for (const k of opts.modifiers ?? []) await page.keyboard.down(k);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await frames(page, 1);
  }
  await page.mouse.up();
  for (const k of [...(opts.modifiers ?? [])].reverse()) await page.keyboard.up(k);
  await frames(page, 2);
}

/** The point at the middle of a window's title bar. */
export async function titleBar(page: Page, id: string) {
  const b = await page.locator(`[data-window-id="${id}"] [data-window-titlebar]`).boundingBox();
  if (!b) throw new Error(`window ${id} has no title bar`);
  // Left of centre: clear of the buttons on the right.
  return { x: b.x + Math.min(60, b.width / 3), y: b.y + b.height / 2 };
}

/**
 * Cross-site pages for browser_embed windows: each `http://f<n>.localhost:<port>/`
 * is its own site (so its own renderer process), served by page.route. A
 * spec that uses them sets `bypassCSP: true`, standing in for
 * FOS_CSP_FRAME_SRC (`http://*.localhost:<port>`), which the shared dev
 * server isn't started with. Each page is tall, so a wheel that reaches it
 * scrolls it.
 */
/** The dev server the chromium project runs (playwright.config.ts). */
export const E2E_ORIGIN = `http://127.0.0.1:${process.env.FOS_E2E_PORT || 5399}`;
const FRAME_PORT = new URL(E2E_ORIGIN).port;
/** A cross-site page for an embed window (its own site under localhost). */
export const frameUrl = (i: number) => `http://f${i}.localhost:${FRAME_PORT}/`;

export async function crossSiteFrames(page: Page): Promise<void> {
  await page.route(/^http:\/\/f\d+\.localhost:\d+\//, (route) =>
    route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: `<!doctype html><html><body style="margin:0;height:4000px;font:16px sans-serif"><p>${new URL(route.request().url()).hostname}</p></body></html>`,
    }),
  );
}

/**
 * Wait until nothing in the canvas has committed for `ms` (late renderer or
 * overlay registrations, queries settling after load), so a "0 commits
 * during" measurement times the gesture and nothing else.
 */
export async function quiet(page: Page, ms = 500, timeout = 10_000): Promise<void> {
  await page.evaluate(
    ({ ms, timeout }) =>
      new Promise<void>((resolve, reject) => {
        const g = window as unknown as { __fosCanvasCommits: number };
        const t0 = performance.now();
        let last = g.__fosCanvasCommits;
        let since = performance.now();
        const tick = () => {
          if (g.__fosCanvasCommits !== last) {
            last = g.__fosCanvasCommits;
            since = performance.now();
          }
          if (performance.now() - since >= ms) return resolve();
          if (performance.now() - t0 > timeout) return reject(new Error(`the canvas kept committing for ${timeout} ms`));
          requestAnimationFrame(tick);
        };
        tick();
      }),
    { ms, timeout },
  );
}
