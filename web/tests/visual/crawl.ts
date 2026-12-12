/**
 * The trigger crawler (W03-10). Per route: every visible `button`, tab,
 * combobox, switch, `[aria-haspopup]`, `summary` and `[data-slot$=trigger]`
 * in the top bar, sidebar, dock and `main`, on the first screen and after each
 * viewport-height scroll step, with no cap. Triggers are keyed by landmark,
 * role and accessible name (a repeat gets `#2`, `#3` in discovery order), so
 * the bell and Settings' Notifications tab don't collide. Destructive names
 * (Q-W03-6) and `[data-destructive]` are listed and never clicked.
 *
 * It has no dependency on the e2e mocks, so W12's live-server crawl (W12-23)
 * uses the same code. The caller reloads the route before every trigger
 * (`findTrigger` re-runs the same discovery on the fresh page).
 */
import type { Page } from '@playwright/test';
import { DESTRUCTIVE, POPUP, TRIGGERS } from './probes/selectors';

export type Landmark = 'topbar' | 'sidebar' | 'dock' | 'main';

export type Trigger = {
  key: string;
  landmark: Landmark;
  role: string;
  name: string;
  /** The scroll step it was first seen at (0 = the first screen). */
  step: number;
  /** Why it is never clicked, or null. */
  skip: 'destructive' | 'disabled' | null;
  /** Its aria-haspopup value (menu, listbox, dialog), or null. */
  popup: string | null;
};

export type CrawlArgs = {
  triggers: string;
  popup: string;
  destructive: string;
  /** Stop at this key, mark it `data-vis-target` and scroll it to the middle of the screen. */
  find?: string;
  /** Pause after each scroll step, for lazy content (ms). */
  settleMs?: number;
};

export type CrawlResult = { triggers: Trigger[]; found: boolean; steps: number };

/** Runs in the page (serialised by Playwright): discovery, and optionally marking one trigger. */
export async function collectTriggers(args: CrawlArgs): Promise<CrawlResult> {
  const re = new RegExp(args.destructive, 'i');
  const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 60);

  const accName = (el: Element): string => {
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
      if (t.trim()) return clean(t);
    }
    const al = el.getAttribute('aria-label');
    if (al?.trim()) return clean(al);
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l?.textContent?.trim()) return clean(l.textContent);
    }
    const txt = (el as HTMLElement).innerText ?? el.textContent ?? '';
    if (txt.trim()) return clean(txt);
    const title = el.getAttribute('title') ?? el.querySelector('[title]')?.getAttribute('title');
    if (title?.trim()) return clean(title);
    return '';
  };
  const landmarkOf = (el: Element): Landmark | null => {
    if (el.closest('[data-slot=app-topbar]')) return 'topbar';
    if (el.closest('[data-slot=dock]')) return 'dock';
    if (el.closest('[data-slot=sidebar]')) return 'sidebar';
    if (el.closest('main')) return 'main';
    return null;
  };
  const visibleNow = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) return false;
    if ((el as HTMLElement).checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return false;
    return !el.closest('[inert], [aria-hidden=true]');
  };
  const roleOf = (el: Element) => el.getAttribute('role') || el.tagName.toLowerCase();

  // the page's scroller: the document if it scrolls, else the tallest scrolling element in main
  const doc = document.scrollingElement ?? document.documentElement;
  let scroller: Element = doc;
  if (doc.scrollHeight <= doc.clientHeight + 1) {
    let best = 0;
    for (const el of document.querySelectorAll('main *')) {
      const cs = getComputedStyle(el);
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1 && el.clientHeight > best) {
        best = el.clientHeight;
        scroller = el;
      }
    }
  }
  const viewH = scroller === doc ? window.innerHeight : scroller.clientHeight;
  scroller.scrollTop = 0;
  await frame();

  const seen = new Set<Element>();
  const counts = new Map<string, number>();
  const out: Trigger[] = [];
  let step = 0;
  for (;;) {
    for (const el of document.querySelectorAll(args.triggers)) {
      if (seen.has(el) || el.closest(args.popup)) continue;
      const landmark = landmarkOf(el);
      if (!landmark || !visibleNow(el)) continue;
      // innermost wins: a trigger wrapper holding a button is one control
      if ([...el.querySelectorAll(args.triggers)].some(visibleNow)) continue;
      seen.add(el);
      const role = roleOf(el);
      const name = accName(el);
      const base = `${landmark}:${role}:${name}`;
      const n = (counts.get(base) ?? 0) + 1;
      counts.set(base, n);
      const key = n === 1 ? base : `${base}#${n}`;
      const disabled = el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled');
      const destructive = re.test(name) || el.closest('[data-destructive]') !== null;
      const hp = el.getAttribute('aria-haspopup');
      const t: Trigger = { key, landmark, role, name, step, skip: destructive ? 'destructive' : disabled ? 'disabled' : null, popup: hp && hp !== 'false' ? hp : null };
      out.push(t);
      if (args.find && key === args.find) {
        document.querySelectorAll('[data-vis-target]').forEach((x) => x.removeAttribute('data-vis-target'));
        el.setAttribute('data-vis-target', '');
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        await frame();
        await frame();
        return { triggers: out, found: true, steps: step };
      }
    }
    const before = scroller.scrollTop;
    const max = scroller.scrollHeight - viewH;
    if (before >= max - 1) break;
    scroller.scrollTop = Math.min(max, before + viewH);
    step++;
    await frame();
    await frame();
    if (args.settleMs) await sleep(args.settleMs);
    if (scroller.scrollTop <= before) break;
  }
  scroller.scrollTop = 0;
  await frame();
  return { triggers: out, found: false, steps: step };
}

export const CRAWL_ARGS: CrawlArgs = { triggers: TRIGGERS, popup: POPUP, destructive: DESTRUCTIVE.source, settleMs: 120 };

/** Every trigger on the page as it is now. */
export async function enumerateTriggers(page: Page, args: Partial<CrawlArgs> = {}): Promise<Trigger[]> {
  const r = await page.evaluate(collectTriggers, { ...CRAWL_ARGS, ...args, find: undefined });
  return r.triggers;
}

/** On a freshly loaded page: find `key` the same way, mark it `[data-vis-target]` and bring it into view. */
export async function findTrigger(page: Page, key: string, args: Partial<CrawlArgs> = {}): Promise<boolean> {
  const r = await page.evaluate(collectTriggers, { ...CRAWL_ARGS, ...args, find: key });
  return r.found;
}

/** The coverage line every report carries: exercised + skipped must equal enumerated (W03-10). */
export type Coverage = { enumerated: number; exercised: string[]; skipped: { key: string; reason: string }[] };
