// @vitest-environment node
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_DEPTH, discoverSubs, walkSubmenus, type SubPath } from './probes/menus';

// W03-27: the submenu walker on a fixture page, in headless Chromium. A menu
// button opens a menu with two submenu triggers ("Move to" and "Share"); "Move
// to" nests three levels deeper, one past the depth cap, and one of its items
// is a plain item, and two of its items share a name. The walker finds and opens every submenu trigger to depth
// 3, never the one at depth 4, and keys same-named items apart.

const FIXTURE = `<!doctype html><html><body style="margin:0">
<main><button id="top" aria-haspopup="menu">More</button></main>
<script>(() => {
  const tree = { 'Move to': { 'Team': { 'Archive': { 'Deep': {} }, 'Later': null }, 'Team ': {} }, 'Share': { 'Copy': null, 'Copy ': null }, 'Rename': null };
  let y = 40;
  function menu(items, depth, x) {
    const m = document.createElement('div');
    m.setAttribute('role', 'menu');
    m.style.cssText = 'position:fixed;top:' + y + 'px;left:' + x + 'px;width:140px;min-height:24px;background:#eee';
    for (const [name, kids] of Object.entries(items)) {
      const it = document.createElement('div');
      it.setAttribute('role', 'menuitem');
      it.textContent = name.trim();
      it.style.cssText = 'height:24px';
      if (kids) {
        it.setAttribute('aria-haspopup', 'menu');
        it.addEventListener('click', () => { if (!it.dataset.open) { it.dataset.open = '1'; menu(kids, depth + 1, x + 150); } });
      }
      m.appendChild(it);
    }
    document.body.appendChild(m);
  }
  document.getElementById('top').addEventListener('click', () => menu(tree, 1, 10));
})();</script>
</body></html>`;

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

const settle = async () => void (await page.waitForTimeout(20));
const fresh = async () => {
  await page.setContent(FIXTURE);
  await page.click('#top');
  await settle();
  return (await page.locator('[role=menu]').count()) > 0;
};

describe('the submenu walker (W03-27)', () => {
  it('opens every submenu trigger to depth 3, and none deeper', async () => {
    await fresh();
    const first = await discoverSubs(page, 'main:button:More');
    expect(first.map((p) => p.subs[0])).toEqual(['menuitem:Move to', 'menuitem:Share']);
    const probed: SubPath[] = [];
    const walk = await walkSubmenus(
      () => page,
      first,
      fresh,
      async (path, open) => {
        probed.push(path);
        await open();
      },
      settle,
    );
    expect(MAX_DEPTH).toBe(3);
    expect(walk.skipped).toEqual([]);
    expect(walk.enumerated).toEqual([
      'main:button:More > menuitem:Move to',
      'main:button:More > menuitem:Share',
      'main:button:More > menuitem:Move to > menuitem:Team',
      'main:button:More > menuitem:Move to > menuitem:Team#2',
      'main:button:More > menuitem:Move to > menuitem:Team > menuitem:Archive',
    ]);
    expect(walk.opened).toEqual(walk.enumerated);
    expect(probed.map((p) => p.subs.length)).toEqual([1, 1, 2, 2, 3]);
  }, 60_000);

  it('reports a submenu trigger that opens nothing as skipped', async () => {
    await page.setContent(FIXTURE.replace("it.addEventListener('click'", "if (name !== 'Share') it.addEventListener('click'"));
    await page.click('#top');
    const first = await discoverSubs(page, 'top');
    const brokenFresh = async () => {
      await page.setContent(FIXTURE.replace("it.addEventListener('click'", "if (name !== 'Share') it.addEventListener('click'"));
      await page.click('#top');
      return true;
    };
    const walk = await walkSubmenus(() => page, first, brokenFresh, async (_p, open) => open(), settle);
    expect(walk.skipped.map((s) => `${s.key}: ${s.reason}`)).toEqual(['top > menuitem:Share: clicked, but no submenu opened']);
    expect(walk.opened.length).toBe(walk.enumerated.length - 1);
  }, 60_000);
});
