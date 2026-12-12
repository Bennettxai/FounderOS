import { expect, type Page } from '@playwright/test';
import { NAV_ITEMS } from '../../src/app/nav';

/** The demo workspace the suite runner turned on (or, in --control, the real one). */
export const WORKSPACE = process.env.FOS_DEMO_WORKSPACE_ID ?? '';
export const CONTROL = process.env.FOS_DEMO_CONTROL === '1';

/** Every module W12-24 names, plus Settings. */
export const MODULE_ROUTES = NAV_ITEMS.map((i) => ({ path: i.href, title: i.label }));

/** The words the demo workspace never shows (W12 §3.13), matched at word edges. */
export const DENY = ['demo', 'sample', 'fake', 'stub', 'fixture', 'mock', 'dummy', 'placeholder', 'lorem', 'test mode', 'fakes on', 'not configured', 'not set up', 'example.com', '.invalid', '.test'];

export function denyHits(text: string): string[] {
  const low = text.toLowerCase();
  return DENY.filter((d) => {
    if (/[ .]/.test(d)) return low.includes(d);
    return new RegExp(`(^|[^a-z0-9])${d}([^a-z0-9]|$)`).test(low);
  });
}

const routed = new WeakSet<Page>();

/**
 * Opens path in the workspace and fails on any request to Brody's stack.
 *
 * The server's per-IP limit (20 a second, upstream's) counts the suite's
 * three browsers on one loopback address together, which no single viewer
 * does. A GET it answers 429 is retried after its Retry-After, as a client
 * backing off would (the page itself and its API reads); a write is never
 * retried. Streams and the build's files pass straight through.
 */
export async function open(page: Page, path: string) {
  if (!routed.has(page)) {
    routed.add(page);
    await page.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), WORKSPACE);
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, async (route) => {
      const req = route.request();
      const kind = req.resourceType();
      if (req.method() !== 'GET' || (kind !== 'document' && !req.url().includes('/api/')) || kind === 'eventsource' || (req.headers()['accept'] ?? '').includes('text/event-stream')) return route.continue();
      for (let i = 0; ; i++) {
        const res = await route.fetch().catch(() => null);
        if (!res) return route.abort().catch(() => undefined);
        if (res.status() !== 429 || i >= 8) return route.fulfill({ response: res }).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 1000 + Math.floor(Math.random() * 500)));
      }
    });
    // Registered last, so it wins over the route above (Playwright runs the newest match).
    await page.route(/127\.0\.0\.1:(8801|5300|4200)\//, (r) => {
      throw new Error(`a request to the running stack: ${r.request().url()}`);
    });
  }
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
  // The route rendered: the shell's main region, and no error screen.
  await expect(page.locator('main'), `${path} rendered`).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Something went wrong'), `${path} has no error screen`).toHaveCount(0);
}

/** Every string a person or a screen reader can meet on the page. */
export async function visibleStrings(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [document.title];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      if (!el) continue;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden') continue;
      const t = (n.textContent ?? '').trim();
      if (t) out.push(t);
    }
    for (const el of document.querySelectorAll('[title],[aria-label],[placeholder],[alt]')) {
      for (const a of ['title', 'aria-label', 'placeholder', 'alt']) {
        const v = el.getAttribute(a);
        if (v) out.push(v);
      }
    }
    return out;
  });
}

export async function expectNoDenyWords(page: Page, where: string) {
  const hits: string[] = [];
  for (const s of await visibleStrings(page)) for (const d of denyHits(s)) hits.push(`${d}: ${s.slice(0, 120)}`);
  expect(hits, `deny-list words on ${where}`).toEqual([]);
}
