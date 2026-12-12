/**
 * Keyboard paths (W03-28), the in-page half. The walk presses Tab and, at
 * each stop, keys the focused element the way the crawler keys a trigger
 * (landmark, role, name, `#n` for a repeat in tab order) and checks that it
 * shows a focus indicator.
 *
 * A focus indicator is an outline or a box-shadow that the focus put there:
 * an outline or box-shadow on the element, its ::before or ::after, its
 * parent or its grandparent that differs between focused and unfocused (read
 * again once the next Tab has moved focus on), or a kit focus ring
 * (`.glass-focus`) that the focus shows near it, within four ancestors (a
 * stage that draws its ring as its own element, as the Brain does). A glass button's resting rim shadow is therefore not an
 * indicator. While the walk reads styles, CSS transitions are switched off
 * with one test-injected rule (`:root[data-vis-kbd-walk]`), so a ring that
 * fades in is read at its end state; the rule is off during every probe
 * window, so the Enter and Esc probes see the app's real motion.
 */
import type { Page } from '@playwright/test';

export type KbdConfig = { popup: string; destructive: string; popupTriggerSlots: string[] };

export type FocusVerdict = { key: string; desc: string; indicator: boolean; how: string };

export type KbdStep = {
  /** Why the walk ends here: focus left the page's elements, or came back to one it already visited. */
  end?: 'body' | 'repeat';
  /** Focus didn't move (inside an iframe or a widget that keeps Tab). */
  stuck?: boolean;
  key?: string;
  desc?: string;
  role?: string;
  /** A tab or a popup trigger: Enter (or Space) gets pressed on it. */
  actionable?: 'tab' | 'popup' | null;
  destructive?: boolean;
  /** The previous stop's focus-indicator verdict, now that focus has left it. */
  prev?: FocusVerdict;
};

export const WALK_STYLE = ':root[data-vis-kbd-walk] *, :root[data-vis-kbd-walk] *::before, :root[data-vis-kbd-walk] *::after { transition: none !important; }';

/** In the page: set up the walk's state (call after every load). */
export function kbdInstall(cfg: KbdConfig): void {
  type Snap = Record<string, string>;
  type State = { visited: WeakSet<Element>; counts: Map<string, number>; prev: { el: Element; key: string; desc: string; snap: Snap } | null; last: Element | null; cfg: KbdConfig };
  const w = window as unknown as { __visKbd?: State & { step: () => KbdStep; finish: () => FocusVerdict | null; focus: (key: string) => boolean; walk: (on: boolean) => void; keyOf: (el: Element) => string } };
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
    const ph = el.getAttribute('placeholder');
    const txt = (el as HTMLElement).innerText ?? el.textContent ?? '';
    if (txt.trim()) return clean(txt);
    if (ph?.trim()) return clean(ph);
    return clean(el.getAttribute('title') ?? '');
  };
  const landmarkOf = (el: Element) =>
    el.closest('[data-slot=app-topbar]') ? 'topbar' : el.closest('[data-slot=dock]') ? 'dock' : el.closest('[data-slot=sidebar]') ? 'sidebar' : el.closest('main') ? 'main' : 'page';
  const roleOf = (el: Element) => el.getAttribute('role') || el.tagName.toLowerCase();
  const desc = (el: Element) => {
    const slot = el.getAttribute('data-slot');
    return `${el.tagName.toLowerCase()}${slot ? `[data-slot=${slot}]` : ''}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''} "${accName(el).slice(0, 32)}"`;
  };
  const baseOf = (el: Element) => `${landmarkOf(el)}:${roleOf(el)}:${accName(el)}`;

  const FIELDS = ['outlineStyle', 'outlineWidth', 'outlineColor', 'boxShadow'] as const;
  const read = (cs: CSSStyleDeclaration) => FIELDS.map((f) => cs[f]).join('|');
  const snap = (el: Element): Snap => {
    const out: Snap = { self: read(getComputedStyle(el)), before: read(getComputedStyle(el, '::before')), after: read(getComputedStyle(el, '::after')) };
    if (el.parentElement) out.parent = read(getComputedStyle(el.parentElement));
    if (el.parentElement?.parentElement) out.grand = read(getComputedStyle(el.parentElement.parentElement));
    // a widget that draws its focus ring as its own element (Brain's stage: the kit's .glass-focus ring in its overlay)
    let scope: Element = el;
    for (let i = 0; i < 4 && scope.parentElement; i++) scope = scope.parentElement;
    out.ring = String([...scope.querySelectorAll('.glass-focus')].filter((r) => !r.closest('[hidden]') && r.getBoundingClientRect().width > 0).length);
    return out;
  };
  const transparent = (c: string) => /^transparent$|rgba\([^)]*,\s*0(\.0+)?\)$/.test(c.trim());
  const ownOutline = (el: Element) => {
    const cs = getComputedStyle(el);
    return cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 && !transparent(cs.outlineColor);
  };
  // Connected: what the focus changed. Gone (removed on blur): its own outline or a shadow while focused, the best left to read.
  const verdict = (p: NonNullable<State['prev']>, outlined: boolean): FocusVerdict => {
    if (!p.el.isConnected) {
      const shadow = !/\|none$/.test(p.snap.self ?? '');
      return { key: p.key, desc: p.desc, indicator: outlined || shadow, how: outlined ? 'outline (element gone)' : shadow ? 'box-shadow (element gone)' : 'none (element gone)' };
    }
    const now = snap(p.el);
    for (const k of Object.keys(p.snap)) if (now[k] !== undefined && now[k] !== p.snap[k]) return { key: p.key, desc: p.desc, indicator: true, how: k };
    return { key: p.key, desc: p.desc, indicator: false, how: 'none' };
  };

  const st: State = { visited: new WeakSet(), counts: new Map(), prev: null, last: null, cfg };
  let prevOutlined = false;
  const re = new RegExp(cfg.destructive, 'i');
  const popupTrigger = (el: Element) => {
    const hp = el.getAttribute('aria-haspopup');
    if (hp && hp !== 'false') return true;
    const slot = el.getAttribute('data-slot') ?? '';
    return cfg.popupTriggerSlots.includes(slot);
  };

  const step = (): KbdStep => {
    const el = document.activeElement;
    let prev: FocusVerdict | undefined;
    if (st.prev && st.prev.el !== el) {
      prev = verdict(st.prev, prevOutlined);
      st.prev = null;
    }
    if (!el || el === document.body || el === document.documentElement) return { end: 'body', prev };
    if (el === st.last) return { stuck: true, prev };
    if (st.visited.has(el)) return { end: 'repeat', prev };
    st.visited.add(el);
    st.last = el;
    const base = baseOf(el);
    const n = (st.counts.get(base) ?? 0) + 1;
    st.counts.set(base, n);
    const key = n === 1 ? base : `${base}#${n}`;
    el.setAttribute('data-vis-kbd', key);
    st.prev = { el, key, desc: desc(el), snap: snap(el) };
    prevOutlined = ownOutline(el);
    const role = roleOf(el);
    const actionable = role === 'tab' ? 'tab' : popupTrigger(el) ? 'popup' : null;
    const destructive = re.test(accName(el)) || el.closest('[data-destructive]') !== null;
    return { key, desc: desc(el), role, actionable, destructive, prev };
  };

  const finish = (): FocusVerdict | null => {
    const p = st.prev;
    if (!p) return null;
    (document.activeElement as HTMLElement | null)?.blur?.();
    st.prev = null;
    return verdict(p, prevOutlined);
  };

  /** Focus the stop `key` again (after Esc lost focus, or a reload): by its mark, else by its key among focusables. */
  const focus = (key: string): boolean => {
    let el = [...document.querySelectorAll('[data-vis-kbd]')].find((x) => x.getAttribute('data-vis-kbd') === key) ?? null;
    if (!el) {
      const counts = new Map<string, number>();
      for (const c of document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [contenteditable=true]')) {
        if (c.tabIndex < 0 || c.hasAttribute('disabled') || c.checkVisibility?.() === false) continue;
        const b = baseOf(c);
        const n = (counts.get(b) ?? 0) + 1;
        counts.set(b, n);
        if ((n === 1 ? b : `${b}#${n}`) === key) {
          el = c;
          break;
        }
      }
    }
    if (!el) return false;
    st.visited.add(el);
    st.last = el;
    (el as HTMLElement).focus({ preventScroll: false });
    if (document.activeElement !== el) return false;
    // the same element keeps the snapshot from when Tab reached it; a new one (after a reload) is read now
    if (!st.prev || st.prev.el !== el) {
      el.setAttribute('data-vis-kbd', key);
      st.prev = { el, key, desc: desc(el), snap: snap(el) };
      prevOutlined = ownOutline(el);
    }
    return true;
  };

  const walk = (on: boolean) => {
    if (on) document.documentElement.setAttribute('data-vis-kbd-walk', '');
    else document.documentElement.removeAttribute('data-vis-kbd-walk');
  };

  w.__visKbd = Object.assign(st, { step, finish, focus, walk, keyOf: baseOf });
}

type KbdHandle = { step: () => KbdStep; finish: () => FocusVerdict | null; focus: (key: string) => boolean; walk: (on: boolean) => void };
type KbdWindow = { __visKbd: KbdHandle };

export async function installKbd(page: Page, cfg: KbdConfig): Promise<void> {
  await page.addStyleTag({ content: WALK_STYLE });
  await page.evaluate(kbdInstall, cfg);
}
export const kbdStep = (page: Page) => page.evaluate(() => (window as unknown as KbdWindow).__visKbd.step());
export const kbdFinish = (page: Page) => page.evaluate(() => (window as unknown as KbdWindow).__visKbd.finish());
export const kbdFocus = (page: Page, key: string) => page.evaluate((k) => (window as unknown as KbdWindow).__visKbd.focus(k), key);
export const kbdWalk = (page: Page, on: boolean) => page.evaluate((o) => (window as unknown as KbdWindow).__visKbd.walk(o), on);
/** Rendered popups now (toasts aside): Esc must close every one it opened. */
export const openPopups = (page: Page, popup: string) =>
  page.evaluate(
    (sel) =>
      [...document.querySelectorAll(sel)].filter((el) => {
        if (/toast/.test(el.getAttribute('data-slot') ?? '')) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 1 && r.height >= 1 && (el as HTMLElement).checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
      }).length,
    popup,
  );
