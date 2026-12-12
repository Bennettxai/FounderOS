/**
 * The in-page half of the harness (W03 §4.2). `installAgent` runs as an init
 * script before the app (Playwright serialises it, so it imports nothing and
 * reads only its argument). It defines `window.__vis`: the at-rest wait, the
 * DOM probes (frost scope and change, bounce, layout shift, clip, fit), and
 * the `data-ground-shift` timeline (W03-19). Node-side code in the other probe
 * files calls it through `page.evaluate`.
 */
import { AVATAR } from './exclusions';
import { CHROME, COLLAPSE_PANEL, FROST_ALLOWED, FROST_PROBED, LANDMARKS, POPUP, WIDGETS } from './selectors';

export type AgentConfig = {
  popup: string;
  landmarks: string[];
  widgets: string;
  frostProbed: string;
  frostAllowed: string[];
  chrome: string;
  avatar: string;
  collapsePanel: string;
};

export const AGENT_CONFIG: AgentConfig = {
  popup: POPUP,
  landmarks: LANDMARKS,
  widgets: WIDGETS,
  frostProbed: FROST_PROBED,
  frostAllowed: FROST_ALLOWED,
  chrome: CHROME,
  avatar: AVATAR,
  collapsePanel: COLLAPSE_PANEL,
};

export type FrostScope = { count: number; outside: string[]; all: string[] };
export type Bounce = { landmark: string; excursion: number; net: number; inMain: boolean };
export type PopupInfo = { desc: string; modal: boolean; rect: Rect };
export type Rect = { x: number; y: number; width: number; height: number };
export type TriggerRead = {
  frostChanged: string[];
  bounced: Bounce[];
  shift: number;
  /** What moved (layout-shift sources): element, from and to, for the report. */
  shiftSources: string[];
  newPopups: PopupInfo[];
  modal: boolean;
  pathBefore: string;
  pathAfter: string;
  samples: number;
  sampleMs: number;
  newClips: ClipFinding[];
  polled: boolean;
};
export type ClipFinding = { widget: string; ancestor: string; kind: 'shadow' | 'border'; cut: number; collapse: boolean; side: string };
export type FitFinding = { check: string; detail: string };
/** `late`, on an on mark: how late a control timer set with the shift's own 550 ms fired (the page's main-thread load). */
export type ShiftMark = { t: number; on: boolean; late?: number };
export type RestResult = { waited: number; skeletons: number };

export type VisAgent = {
  shifts: ShiftMark[];
  rest: (maxMs?: number) => Promise<RestResult>;
  /** `extra`: the route's own frost surfaces (budgets.json), matched on the element or an ancestor. */
  frostScope: (extra?: string[]) => FrostScope;
  arm: (opts?: { poll?: boolean }) => void;
  read: () => TriggerRead;
  clip: () => ClipFinding[];
  fit: () => FitFinding[];
  rafRate: (ms: number) => Promise<number>;
  desc: (el: Element) => string;
  rects: (selector: string) => Rect[];
};

declare global {
  interface Window {
    __vis: VisAgent;
  }
}

export function installAgent(cfg: AgentConfig): void {
  const w = window as unknown as { __vis?: unknown };
  if (w.__vis) return;

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

  // ---- the data-ground-shift timeline, from document start (W03-07, W03-19) ----
  // Init scripts can run before <html> exists, so watch the document (subtree) for the attribute.
  const shifts: ShiftMark[] = [];
  let shiftOn = document.documentElement?.hasAttribute('data-ground-shift') ?? false;
  if (shiftOn) shifts.push({ t: performance.now(), on: true });
  new MutationObserver(() => {
    const on = document.documentElement?.hasAttribute('data-ground-shift') ?? false;
    if (on !== shiftOn) {
      shiftOn = on;
      const mark: ShiftMark = { t: performance.now(), on };
      shifts.push(mark);
      // A control timer set at the same moment as the kit's 550 ms one: how late the page's own main thread made
      // it fire (a stage drawing every frame) is the page's load, not the shift's length (W03-07)
      if (on) setTimeout(() => (mark.late = Math.max(0, performance.now() - mark.t - 550)), 550);
    }
  }).observe(document, { attributes: true, attributeFilter: ['data-ground-shift'], subtree: true });

  // ---- layout shifts, from document start (W03-13) ----
  type ShiftSource = { node?: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly };
  const layoutShifts: { t: number; v: number; sources: ShiftSource[] }[] = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const x = e as unknown as { value: number; sources?: ShiftSource[] };
        layoutShifts.push({ t: e.startTime, v: x.value, sources: x.sources ?? [] });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {
    /* no layout-shift entries in this browser */
  }

  function desc(el: Element): string {
    const tag = el.tagName.toLowerCase();
    const slot = el.getAttribute('data-slot');
    const tid = el.getAttribute('data-testid');
    const role = el.getAttribute('role');
    const cls = [...el.classList].filter((c) => c.startsWith('glass-') && c !== 'glass-arrive').slice(0, 2);
    const label = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 32);
    return `${tag}${slot ? `[data-slot=${slot}]` : ''}${tid ? `[data-testid=${tid}]` : ''}${role ? `[role=${role}]` : ''}${cls.map((c) => `.${c}`).join('')}${label ? ` "${label}"` : ''}`;
  }

  function rendered(el: Element): boolean {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const v = (el as HTMLElement).checkVisibility?.({ checkOpacity: false, checkVisibilityCSS: true });
    return v !== false;
  }

  function rectOf(el: Element): Rect {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }

  function inPopup(el: Element): boolean {
    return el.closest(cfg.popup) !== null;
  }

  // CR12, W03-20: avatars are never landmarks. The only selector this ignores is the avatar marker.
  const ignoreLandmarksIn = (selector: string) => (el: Element) => el.closest(selector) !== null;
  const inAvatar = ignoreLandmarksIn(cfg.avatar);

  // ---- at rest: every finite animation finished (at most maxMs), then 500 ms (W03 §4) ----
  async function rest(maxMs = 3000): Promise<RestResult> {
    const t0 = performance.now();
    const left = () => maxMs - (performance.now() - t0);
    const finite = () =>
      document.getAnimations().filter((a) => {
        if (a.playState !== 'running' && !a.pending) return false;
        const t = a.effect?.getComputedTiming();
        return !!t && t.iterations !== Infinity && t.endTime !== Infinity;
      });
    const skeletons = () => [...document.querySelectorAll('main [data-slot=skeleton]')].filter(rendered).length;
    while (left() > 0) {
      const running = finite();
      if (!running.length && !skeletons()) break;
      if (running.length) await Promise.race([Promise.all(running.map((a) => a.finished.catch(() => undefined))), sleep(Math.max(0, left()))]);
      else await sleep(Math.min(100, Math.max(0, left())));
      await frame();
    }
    const sk = skeletons();
    await sleep(500);
    return { waited: performance.now() - t0, skeletons: sk };
  }

  // ---- frost scope (W03-01) ----
  function frostAllowed(el: Element, cs: CSSStyleDeclaration, extra: string[] = []): boolean {
    if (cfg.frostAllowed.some((s) => el.matches(s))) return true;
    if (extra.some((s) => el.closest(s) !== null)) return true;
    if (inPopup(el)) return true;
    return el.matches(cfg.chrome) && (cs.position === 'sticky' || cs.position === 'fixed');
  }

  function frostOf(cs: CSSStyleDeclaration): string {
    return cs.backdropFilter || (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none';
  }

  function frostScope(extra: string[] = []): FrostScope {
    const all: string[] = [];
    const outside: string[] = [];
    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      const f = frostOf(cs);
      if (!f || f === 'none') continue;
      if (!rendered(el)) continue;
      const d = desc(el);
      all.push(d);
      if (!frostAllowed(el, cs, extra)) outside.push(d);
    }
    return { count: all.length, outside, all };
  }

  // ---- clip (W03-16) ----
  type Ext = { l: number; r: number; t: number; b: number };
  function transparentColour(s: string): boolean {
    const t = s.trim();
    if (t.startsWith('transparent')) return true;
    return /(?:,\s*|\/\s*)0(?:\.0+)?\s*\)/.test(t.slice(0, t.indexOf(')') + 1));
  }
  function splitShadows(v: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of v) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }
  function shadowExtents(el: Element): Ext {
    const v = getComputedStyle(el).boxShadow;
    const e: Ext = { l: 0, r: 0, t: 0, b: 0 };
    if (!v || v === 'none') return e;
    for (const s of splitShadows(v)) {
      if (/\binset\b/.test(s)) continue;
      const colour = s.match(/^\s*([a-z-]+\([^)]*\)|#[0-9a-f]+|[a-z]+)/i)?.[1] ?? '';
      if (colour && transparentColour(colour)) continue;
      const nums = [...s.replace(/[a-z-]+\([^)]*\)/gi, '').matchAll(/(-?\d*\.?\d+)px/g)].map((m) => Number(m[1]));
      const [x = 0, y = 0, blur = 0, spread = 0] = nums;
      const reach = blur + spread;
      e.l = Math.max(e.l, reach - x);
      e.r = Math.max(e.r, reach + x);
      e.t = Math.max(e.t, reach - y);
      e.b = Math.max(e.b, reach + y);
    }
    return e;
  }
  function transformed(cs: CSSStyleDeclaration): boolean {
    return cs.transform !== 'none' || (cs.translate !== 'none' && cs.translate !== '') || (cs.scale !== 'none' && cs.scale !== '') || (cs.rotate !== 'none' && cs.rotate !== '');
  }
  const clipsAxis = (o: string) => o !== 'visible';
  const scrolls = (o: string) => o === 'auto' || o === 'scroll';

  function clipFindings(): ClipFinding[] {
    const out: ClipFinding[] = [];
    for (const wEl of document.querySelectorAll(cfg.widgets)) {
      if (!rendered(wEl)) continue;
      const box = wEl.getBoundingClientRect();
      const ext = shadowExtents(wEl);
      let between = false; // a transformed element between the widget and the ancestor
      let escape: 'none' | 'absolute' | 'fixed' = 'none';
      const wcs = getComputedStyle(wEl);
      if (wcs.position === 'fixed') escape = 'fixed';
      else if (wcs.position === 'absolute') escape = 'absolute';
      for (let a = wEl.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a);
        const positioned = cs.position !== 'static';
        const isTransformed = transformed(cs);
        // Containing blocks: an absolute box escapes non-positioned ancestors, a fixed box escapes all but transformed ones.
        const skip = (escape === 'absolute' && !positioned && !isTransformed) || (escape === 'fixed' && !isTransformed);
        if (!skip) {
          const contain = cs.contain || '';
          const paintContain = /\b(paint|strict|content)\b/.test(contain);
          const ox = cs.overflowX;
          const oy = cs.overflowY;
          const clipX = clipsAxis(ox) || paintContain;
          const clipY = clipsAxis(oy) || paintContain;
          const masked = (cs.clipPath && cs.clipPath !== 'none') || ((cs as unknown as { maskImage?: string }).maskImage ?? 'none') !== 'none';
          if ((clipX || clipY || masked) && !between) {
            const r = a.getBoundingClientRect();
            const he = a as HTMLElement;
            const margin = cs.overflowX === 'clip' || cs.overflowY === 'clip' ? parseFloat(cs.overflowClipMargin || '0') || 0 : 0;
            // the clip rect per axis: scroll extent on a scrolling axis, the padding box otherwise, the border box for clip-path and mask
            const padL = r.left + he.clientLeft;
            const padT = r.top + he.clientTop;
            const padW = he.clientWidth || r.width;
            const padH = he.clientHeight || r.height;
            let L = -Infinity;
            let R = Infinity;
            let T = -Infinity;
            let B = Infinity;
            const sx = scrolls(ox) && !paintContain;
            const sy = scrolls(oy) && !paintContain;
            if (clipX) {
              L = sx ? padL - he.scrollLeft : padL - margin;
              R = sx ? L + he.scrollWidth : padL + padW + margin;
            }
            if (clipY) {
              T = sy ? padT - he.scrollTop : padT - margin;
              B = sy ? T + he.scrollHeight : padT + padH + margin;
            }
            if (masked) {
              L = Math.max(L, r.left);
              R = Math.min(R, r.right);
              T = Math.max(T, r.top);
              B = Math.min(B, r.bottom);
            }
            const tol = 1;
            // a visually hidden container (a 1 px clip, the screen-reader pattern) hides the widget on purpose
            if (R - L < 2 || B - T < 2) break;
            const inside = box.left >= L - tol && box.right <= R + tol && box.top >= T - tol && box.bottom <= B + tol;
            const collapse = a.matches(cfg.collapsePanel);
            if (inside) {
              const cuts: [string, number][] = [
                ['left', L - (box.left - ext.l)],
                ['right', box.right + ext.r - R],
                ['top', T - (box.top - ext.t)],
                ['bottom', box.bottom + ext.b - B],
              ];
              const worst = cuts.reduce((m, c) => (c[1] > m[1] ? c : m), ['', 0] as [string, number]);
              if (worst[1] > tol) out.push({ widget: desc(wEl), ancestor: desc(a), kind: 'shadow', cut: Math.round(worst[1] * 10) / 10, collapse, side: worst[0] });
            } else {
              // (b): the border box cut by an ancestor that isn't a scroll container on that axis
              const cuts: [string, number][] = [];
              if (!sx) cuts.push(['left', L - box.left], ['right', box.right - R]);
              if (!sy) cuts.push(['top', T - box.top], ['bottom', box.bottom - B]);
              if (masked && (sx || sy)) cuts.push(['left', r.left - box.left], ['right', box.right - r.right]);
              const worst = cuts.reduce((m, c) => (c[1] > m[1] ? c : m), ['', 0] as [string, number]);
              // a widget wholly outside a non-scrolling clip is hidden on purpose (a closed panel), not cut
              const overlaps = box.right > L && box.left < R && box.bottom > T && box.top < B;
              if (worst[1] > tol && overlaps) out.push({ widget: desc(wEl), ancestor: desc(a), kind: 'border', cut: Math.round(worst[1] * 10) / 10, collapse, side: worst[0] });
            }
          }
        }
        if (isTransformed) between = true;
        if (escape === 'absolute' && (positioned || isTransformed)) escape = cs.position === 'fixed' ? 'fixed' : cs.position === 'absolute' ? 'absolute' : 'none';
        else if (escape === 'fixed' && isTransformed) escape = 'none';
        if (escape === 'none') {
          if (cs.position === 'fixed') escape = 'fixed';
          else if (cs.position === 'absolute') escape = 'absolute';
        }
      }
    }
    return out;
  }

  // ---- fit (W03-17) ----
  function clipsHorizontally(el: Element): boolean {
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      if (getComputedStyle(a).overflowX !== 'visible') return true;
    }
    return false;
  }
  function inScrollerWithin(el: Element, root: Element): boolean {
    for (let a = el.parentElement; a && a !== root; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') return true;
    }
    return false;
  }
  function outermost(list: Element[]): Element[] {
    const set = new Set(list);
    return list.filter((el) => {
      for (let a = el.parentElement; a; a = a.parentElement) if (set.has(a)) return false;
      return true;
    });
  }
  function fit(): FitFinding[] {
    const out: FitFinding[] = [];
    const vw = window.innerWidth;
    const de = document.documentElement;
    const sideways = de.scrollWidth - de.clientWidth;
    if (sideways > 0) out.push({ check: 'page scrolls sideways', detail: `${sideways}px` });

    const past: Element[] = [];
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || r.right <= vw + 1) continue;
      if (!rendered(el) || clipsHorizontally(el)) continue;
      past.push(el);
    }
    for (const el of outermost(past)) out.push({ check: 'past the right edge', detail: `${desc(el)} by ${Math.round(el.getBoundingClientRect().right - vw)}px` });

    // a fixed layer (the dock) floats over the page by design: it is checked against the sidebar below, not as overlap
    const floating = (el: Element) => {
      for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).position === 'fixed') return true;
      return false;
    };
    // Not the widget's own layout: a visually hidden element (Base UI's hidden form inputs: clipped to nothing and
    // position: fixed) and anything fixed to the viewport. Faces carried a backdrop-filter until kit v1.1.0
    // (L-W03-1), which made a face the containing block of a fixed child; now the viewport is.
    const offLayout = (el: Element, w: Element) => {
      const cs = getComputedStyle(el);
      if (/rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(cs.clip) || cs.clipPath === 'inset(50%)') return true;
      if (floating(w)) return false;
      for (let a: Element | null = el; a && a !== w; a = a.parentElement) if (getComputedStyle(a).position === 'fixed') return true;
      return false;
    };
    const widgets = [...document.querySelectorAll(cfg.widgets)].filter((el) => rendered(el) && !inPopup(el) && !floating(el));
    for (let i = 0; i < widgets.length; i++) {
      for (let j = i + 1; j < widgets.length; j++) {
        const a = widgets[i]!;
        const b = widgets[j]!;
        if (a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const ow = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const oh = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (ow > 1 && oh > 1) out.push({ check: 'widgets overlap', detail: `${desc(a)} and ${desc(b)} by ${Math.round(ow)}x${Math.round(oh)}px` });
      }
    }

    for (const wEl of widgets) {
      if (getComputedStyle(wEl).overflowX !== 'visible' || getComputedStyle(wEl).overflowY !== 'visible') continue;
      const wr = wEl.getBoundingClientRect();
      const spill: Element[] = [];
      for (const el of wEl.querySelectorAll('*')) {
        if (!rendered(el) || inScrollerWithin(el, wEl) || offLayout(el, wEl)) continue;
        const r = el.getBoundingClientRect();
        const by = Math.max(wr.left - r.left, r.right - wr.right, wr.top - r.top, r.bottom - wr.bottom);
        if (by > 1) spill.push(el);
      }
      for (const el of outermost(spill)) {
        const r = el.getBoundingClientRect();
        const by = Math.max(wr.left - r.left, r.right - wr.right, wr.top - r.top, r.bottom - wr.bottom);
        out.push({ check: 'content past its widget', detail: `${desc(el)} out of ${desc(wEl)} by ${Math.round(by)}px` });
      }
    }

    const bar = document.querySelector('[data-slot=app-topbar]');
    if (bar && rendered(bar)) {
      const br = bar.getBoundingClientRect();
      const out1: Element[] = [];
      for (const el of bar.querySelectorAll('*')) {
        if (!rendered(el) || inPopup(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.left < br.left - 1 || r.right > br.right + 1 || r.top < br.top - 1 || r.bottom > br.bottom + 1) out1.push(el);
      }
      for (const el of outermost(out1)) out.push({ check: 'top-bar child outside the bar', detail: desc(el) });
    }

    const sidebar = [...document.querySelectorAll('[data-slot=sidebar]:not([data-mobile])')].find(rendered);
    const dock = [...document.querySelectorAll('[data-slot=dock]')].find(rendered);
    if (sidebar && dock) {
      const s = sidebar.getBoundingClientRect();
      const d = dock.getBoundingClientRect();
      const ow = Math.min(s.right, d.right) - Math.max(s.left, d.left);
      const oh = Math.min(s.bottom, d.bottom) - Math.max(s.top, d.top);
      if (ow > 0 && oh > 0) out.push({ check: 'dock over the sidebar', detail: `${Math.round(ow * oh)}px²` });
    }

    if (sidebar) {
      const saved = new Map<Element, [number, number]>();
      const save = (el: Element) => {
        for (let a: Element | null = el; a; a = a.parentElement) if (!saved.has(a)) saved.set(a, [a.scrollLeft, a.scrollTop]);
      };
      for (const item of sidebar.querySelectorAll('a[href]')) {
        if ((item as HTMLElement).checkVisibility?.({ checkVisibilityCSS: true }) === false) continue;
        save(item);
        item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = item.getBoundingClientRect();
        let visible = r.height >= 1 && r.top >= -1 && r.bottom <= window.innerHeight + 1;
        for (let a = item.parentElement; a && visible && a !== document.body; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (cs.overflowY === 'visible' && cs.overflowX === 'visible') continue;
          const ar = a.getBoundingClientRect();
          if (r.top < ar.top - 1 || r.bottom > ar.bottom + 1) visible = false;
        }
        if (!visible) out.push({ check: "a nav item can't be scrolled into view", detail: desc(item) });
      }
      for (const [el, [x, y]] of saved) {
        el.scrollLeft = x;
        el.scrollTop = y;
      }
      window.scrollTo(0, 0);
    }
    return out;
  }

  // ---- trigger probes: frost change, bounce, layout shift, new popups, new clips (W03-11 to W03-13) ----
  type Track = { ys: number[]; xs: number[]; inMain: boolean };
  let armed: {
    t0: number;
    frost: Map<Element, string>;
    popups: Set<Element>;
    track: Record<string, Track>;
    done: boolean;
    path: string;
    clips: Map<string, number>;
    samples: number;
    timer: number | null;
    polled: boolean;
  } | null = null;

  const clipKey = (c: ClipFinding) => `${c.kind}|${c.widget}|${c.ancestor}`;

  function sample() {
    if (!armed) return;
    armed.samples++;
    for (const sel of cfg.landmarks) {
      let i = 0;
      for (const el of document.querySelectorAll(sel)) {
        if (inPopup(el) || inAvatar(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 && r.height < 1) continue;
        const t = (armed.track[`${sel}#${i}`] ??= { ys: [], xs: [], inMain: el.closest('main') !== null && el.closest('[data-slot=app-topbar]') === null });
        t.ys.push(r.top);
        t.xs.push(r.left);
        i++;
      }
    }
  }

  function arm(opts: { poll?: boolean } = {}) {
    const frost = new Map<Element, string>();
    for (const el of document.querySelectorAll(cfg.frostProbed)) if (!inPopup(el)) frost.set(el, frostOf(getComputedStyle(el)));
    // a popup kept mounted while closed (a select's list after its first open) is new when it shows again
    const popups = new Set([...document.querySelectorAll(cfg.popup)].filter((el) => el.matches('.glass-scrim') || rendered(el)));
    const clips = new Map<string, number>();
    for (const c of clipFindings()) clips.set(clipKey(c), (clips.get(clipKey(c)) ?? 0) + 1);
    armed = { t0: performance.now(), frost, popups, track: {}, done: false, path: location.pathname, clips, samples: 0, timer: null, polled: !!opts.poll };
    sample();
    if (opts.poll) {
      armed.timer = window.setInterval(sample, 16);
    } else {
      const tick = () => {
        if (!armed || armed.done) return;
        sample();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }

  function read(): TriggerRead {
    const a = armed;
    if (!a) throw new Error('read() before arm()');
    a.done = true;
    if (a.timer !== null) clearInterval(a.timer);
    const frostChanged: string[] = [];
    for (const [el, before] of a.frost) {
      if (!el.isConnected || inPopup(el)) continue;
      if (frostOf(getComputedStyle(el)) !== before) frostChanged.push(desc(el));
    }
    const bounced: Bounce[] = [];
    for (const [k, t] of Object.entries(a.track)) {
      if (t.ys.length < 2) continue;
      // Each axis on its own: a landmark that rises and settles back while its row also scrolls sideways (a kit
      // TabsList revealing its active tab, kit v1.1.0's overflow="scroll") still bounced
      const axis = (vs: number[]) => ({ net: Math.abs(vs[vs.length - 1]! - vs[0]!), excursion: Math.max(...vs.map((v) => Math.abs(v - vs[0]!))) });
      const hit = [axis(t.ys), axis(t.xs)].filter((a) => a.net <= 1 && a.excursion > 4).sort((a, b) => b.excursion - a.excursion)[0];
      if (hit) bounced.push({ landmark: k, excursion: Math.round(hit.excursion * 10) / 10, net: Math.round(hit.net * 10) / 10, inMain: t.inMain });
    }
    // the page moving counts; a popup repositioning itself (a dialog growing as it loads) is the popup, not the page
    const onPage = (src: ShiftSource) => !(src.node instanceof Element && inPopup(src.node));
    const shiftsSince = layoutShifts.filter((s) => s.t >= a.t0 && (!s.sources.length || s.sources.some(onPage)));
    const shift = shiftsSince.reduce((s, e) => s + e.v, 0);
    const shiftSources = shiftsSince
      .flatMap((e) => e.sources)
      .slice(0, 6)
      .map((src) => `${src.node instanceof Element ? desc(src.node) : src.node ? '#text' : '?'} y ${Math.round(src.previousRect.y)} -> ${Math.round(src.currentRect.y)}, x ${Math.round(src.previousRect.x)} -> ${Math.round(src.currentRect.x)}`);
    const newPopups: PopupInfo[] = [];
    let modal = false;
    for (const el of document.querySelectorAll(cfg.popup)) {
      if (a.popups.has(el)) continue;
      const isScrim = el.matches('.glass-scrim');
      if (!isScrim && !rendered(el)) continue;
      // a popup inside another new popup is the same popup
      if (!isScrim && el.parentElement?.closest(cfg.popup) && !a.popups.has(el.parentElement.closest(cfg.popup)!)) continue;
      const m = isScrim || el.getAttribute('aria-modal') === 'true';
      modal ||= m;
      newPopups.push({ desc: desc(el), modal: m, rect: rectOf(el) });
    }
    const newClips: ClipFinding[] = [];
    const seen = new Map<string, number>();
    for (const c of clipFindings()) {
      const k = clipKey(c);
      seen.set(k, (seen.get(k) ?? 0) + 1);
      if ((seen.get(k) ?? 0) > (a.clips.get(k) ?? 0)) newClips.push(c);
    }
    armed = null;
    return {
      frostChanged,
      bounced,
      shift: Math.round(shift * 10000) / 10000,
      shiftSources,
      newPopups,
      modal,
      pathBefore: a.path,
      pathAfter: location.pathname,
      samples: a.samples,
      sampleMs: performance.now() - a.t0,
      newClips,
      polled: a.polled,
    };
  }

  async function rafRate(ms: number): Promise<number> {
    let n = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      await frame();
      n++;
    }
    return (n * 1000) / (performance.now() - t0);
  }

  function rects(selector: string): Rect[] {
    return [...document.querySelectorAll(selector)].filter(rendered).map(rectOf);
  }

  const agent: VisAgent = { shifts, rest, frostScope, arm, read, clip: clipFindings, fit, rafRate, desc, rects };
  (window as unknown as { __vis: VisAgent }).__vis = agent;
}
