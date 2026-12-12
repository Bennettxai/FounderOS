// @vitest-environment node
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enumerateTriggers, findTrigger } from './crawl';

// W03-10: the crawler on a fixture page, in headless Chromium. It finds every
// planted trigger (including one only reached by scrolling), keeps destructive
// and disabled ones listed but unclicked, counts a wrapper and its button as
// one control, ignores hidden ones and popups, and keys same-named triggers
// apart (the bell and Settings' Notifications tab).

const FIXTURE = `<!doctype html><html><body style="margin:0">
<nav data-slot="sidebar" style="position:fixed;left:0;top:0;width:200px;height:100vh">
  <button>Ada Founder</button>
  <a href="/x">A link is not a trigger</a>
</nav>
<main style="margin-left:200px">
  <header data-slot="app-topbar" style="position:sticky;top:0;height:56px">
    <button aria-label="Notifications"></button>
    <button aria-label="Toggle sidebar"><svg></svg></button>
    <div data-slot="popover-trigger"><button>Appearance</button></div>
  </header>
  <div role="tablist"><button role="tab">Workspace</button><button role="tab">Notifications</button></div>
  <label for="cat">Category</label><div id="cat" role="combobox" tabindex="0">Every category</div>
  <button role="switch" aria-checked="false">Reduce transparency</button>
  <span aria-haspopup="menu" tabindex="0">More</span>
  <details><summary>Advanced</summary><p>…</p></details>
  <button>Edit</button><button>Edit</button>
  <button>Delete project</button>
  <div data-destructive><button>Wipe</button></div>
  <button disabled>Send</button>
  <button style="display:none">Hidden</button>
  <div style="height:1600px"></div>
  <button>Below the fold</button>
</main>
<div data-slot="dock" style="position:fixed;bottom:0;left:300px"><button>Open chat</button></div>
<div role="dialog" style="position:fixed;top:0;right:0"><button>Inside a popup</button></div>
<button style="position:fixed;bottom:0;right:0">Outside every landmark</button>
</body></html>`;

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.setContent(FIXTURE);
}, 60_000);

afterAll(async () => {
  await browser?.close();
}, 60_000);

describe('the trigger crawler (W03-10)', () => {
  it('finds every planted trigger, keyed by landmark, role and name', async () => {
    const keys = (await enumerateTriggers(page, { settleMs: 0 })).map((t) => t.key);
    expect(keys.sort()).toEqual(
      [
        'sidebar:button:Ada Founder',
        'topbar:button:Notifications',
        'topbar:button:Toggle sidebar',
        'topbar:button:Appearance',
        'main:tab:Workspace',
        'main:tab:Notifications',
        'main:combobox:Category',
        'main:switch:Reduce transparency',
        'main:span:More',
        'main:summary:Advanced',
        'main:button:Edit',
        'main:button:Edit#2',
        'main:button:Delete project',
        'main:button:Wipe',
        'main:button:Send',
        'main:button:Below the fold',
        'dock:button:Open chat',
      ].sort(),
    );
  });

  it('lists destructive and disabled triggers as skipped, with the reason', async () => {
    const all = await enumerateTriggers(page, { settleMs: 0 });
    const skip = Object.fromEntries(all.filter((t) => t.skip).map((t) => [t.key, t.skip]));
    expect(skip).toEqual({ 'main:button:Delete project': 'destructive', 'main:button:Wipe': 'destructive', 'main:button:Send': 'disabled' });
  });

  it('finds the trigger below the fold after a scroll step', async () => {
    const t = (await enumerateTriggers(page, { settleMs: 0 })).find((x) => x.key === 'main:button:Below the fold');
    expect(t?.step).toBeGreaterThan(0);
  });

  it('keys two same-named triggers apart, and the bell apart from the Notifications tab', async () => {
    const keys = (await enumerateTriggers(page, { settleMs: 0 })).map((t) => t.key);
    expect(keys.filter((k) => k.endsWith(':Notifications'))).toEqual(['topbar:button:Notifications', 'main:tab:Notifications']);
    expect(keys.filter((k) => k.startsWith('main:button:Edit'))).toEqual(['main:button:Edit', 'main:button:Edit#2']);
  });

  it('findTrigger marks the same element again on a fresh load, and brings it into view', async () => {
    await page.setContent(FIXTURE);
    expect(await findTrigger(page, 'main:button:Edit#2', { settleMs: 0 })).toBe(true);
    const marked = page.locator('[data-vis-target]');
    await expect.poll(() => marked.count()).toBe(1);
    expect(await marked.evaluate((el) => [...document.querySelectorAll('main button')].filter((b) => b.textContent === 'Edit').indexOf(el as HTMLButtonElement))).toBe(1);
    expect(await findTrigger(page, 'main:button:Below the fold', { settleMs: 0 })).toBe(true);
    expect(await page.locator('[data-vis-target]').isVisible()).toBe(true);
    const inView = await page.locator('[data-vis-target]').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight;
    });
    expect(inView).toBe(true);
    expect(await findTrigger(page, 'main:button:No such thing', { settleMs: 0 })).toBe(false);
  });
});
