/**
 * Nested menus (W03-27): open a menu, find the submenu triggers inside it
 * (`[role=menuitem][aria-haspopup]`), open each one, and the ones inside
 * that, to depth 3. Each open menu is marked `data-vis-menu=<depth>` as it
 * appears, so the submenu triggers of the menu just opened are told apart
 * from its parent's. Items are keyed inside their menu by role and name (a
 * repeat gets `#2`), and a path is the top trigger's crawler key followed by
 * those keys.
 *
 * The walker takes a `fresh` callback that brings the page back to its
 * starting state (a reload), so every probed open starts from rest with only
 * its parent menus open. It has no dependency on the mocks or the routes, so
 * a fixture page can prove it (menus.test.ts).
 */
import type { Page } from '@playwright/test';
import { SUBMENU_TRIGGERS } from './selectors';

export const MAX_DEPTH = 3;

type InPage = { sub: string; popup: string; depth: number; key?: string };

/** In the page: mark rendered menus that have no depth yet with `depth`; return how many. */
export function markMenus(a: InPage): number {
  let n = 0;
  for (const el of document.querySelectorAll('[role=menu]')) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || el.hasAttribute('data-vis-menu')) continue;
    el.setAttribute('data-vis-menu', String(a.depth));
    n++;
  }
  return n;
}

/** In the page: the submenu triggers inside the menus marked `depth`, keyed; with `key`, mark that one `data-vis-target`. */
export function subTriggers(a: InPage): string[] {
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 60);
  const counts = new Map<string, number>();
  const keys: string[] = [];
  document.querySelectorAll('[data-vis-target]').forEach((x) => x.removeAttribute('data-vis-target'));
  for (const menu of document.querySelectorAll(`[data-vis-menu="${a.depth}"]`)) {
    for (const el of menu.querySelectorAll(a.sub)) {
      // an item of a nested menu inside this one belongs to that menu
      if (el.closest('[role=menu]') !== menu) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const name = clean(el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.textContent || '');
      const base = `${el.getAttribute('role') || el.tagName.toLowerCase()}:${name}`;
      const n = (counts.get(base) ?? 0) + 1;
      counts.set(base, n);
      const key = n === 1 ? base : `${base}#${n}`;
      keys.push(key);
      if (a.key === key) el.setAttribute('data-vis-target', '');
    }
  }
  return keys;
}

export const menuArgs = (depth: number, key?: string): InPage => ({ sub: SUBMENU_TRIGGERS, popup: '[role=menu]', depth, key });

export async function waitFrames(page: Page, n = 2) {
  await page.evaluate((k) => new Promise<void>((r) => {
    let i = 0;
    const f = () => (++i >= k ? r() : requestAnimationFrame(f));
    requestAnimationFrame(f);
  }), n);
}

/** Click the submenu trigger at `key` inside the menus marked `depth`. False when it isn't there. */
export async function clickSub(page: Page, depth: number, key: string): Promise<boolean> {
  const keys = await page.evaluate(subTriggers, menuArgs(depth, key));
  if (!keys.includes(key)) return false;
  await page.locator('[data-vis-target]').click({ timeout: 2500 });
  return true;
}

/** Open the submenu at `key` inside the menus marked `depth`, wait, and mark what opened as depth + 1. */
export async function openSub(page: Page, depth: number, key: string, settle: () => Promise<void>): Promise<boolean> {
  if (!(await clickSub(page, depth, key))) return false;
  await settle();
  await page.evaluate(markMenus, menuArgs(depth + 1));
  return true;
}

export type SubPath = { top: string; subs: string[] };
export const pathKey = (p: SubPath) => [p.top, ...p.subs].join(' > ');

export type Walk = {
  /** Every submenu trigger found inside an open menu, to MAX_DEPTH. */
  enumerated: string[];
  opened: string[];
  skipped: { key: string; reason: string }[];
};

/** The submenu triggers in the menu that is open now, as depth 1 (call right after the top menu opened). */
export async function discoverSubs(page: Page, top: string): Promise<SubPath[]> {
  await page.evaluate(markMenus, menuArgs(1));
  return (await page.evaluate(subTriggers, menuArgs(1))).map((k) => ({ top, subs: [k] }));
}

/**
 * Walk the submenus under one top-level menu trigger, breadth first, from the
 * depth-1 submenu triggers `first` (discoverSubs). For each path, `fresh`
 * reloads the page and opens the top menu (false if it didn't open), the
 * parent submenus are opened and settled, and `probe` opens the target under
 * whatever probes the caller arms. `page()` is the page `fresh` made.
 */
export async function walkSubmenus(
  page: () => Page,
  first: SubPath[],
  fresh: () => Promise<boolean>,
  probe: (path: SubPath, open: () => Promise<void>) => Promise<void>,
  settle: () => Promise<void>,
): Promise<Walk> {
  const out: Walk = { enumerated: first.map(pathKey), opened: [], skipped: [] };
  const queue = [...first];
  while (queue.length) {
    const path = queue.shift()!;
    if (!(await fresh())) {
      out.skipped.push({ key: pathKey(path), reason: 'the top menu did not open again' });
      continue;
    }
    const p = page();
    await p.evaluate(markMenus, menuArgs(1));
    let ok = true;
    for (let d = 0; d < path.subs.length - 1 && ok; d++) ok = await openSub(p, d + 1, path.subs[d]!, settle);
    if (!ok) {
      out.skipped.push({ key: pathKey(path), reason: 'a parent submenu did not open again' });
      continue;
    }
    const depth = path.subs.length;
    let found = false;
    await probe(path, async () => void (found = await clickSub(p, depth, path.subs[depth - 1]!)));
    if (!found) {
      out.skipped.push({ key: pathKey(path), reason: 'not found in its menu' });
      continue;
    }
    if (!(await p.evaluate(markMenus, menuArgs(depth + 1)))) {
      out.skipped.push({ key: pathKey(path), reason: 'clicked, but no submenu opened' });
      continue;
    }
    out.opened.push(pathKey(path));
    if (depth < MAX_DEPTH) {
      const kids = (await p.evaluate(subTriggers, menuArgs(depth + 1))).map((k) => ({ top: path.top, subs: [...path.subs, k] }));
      out.enumerated.push(...kids.map(pathKey));
      queue.push(...kids);
    }
  }
  return out;
}
