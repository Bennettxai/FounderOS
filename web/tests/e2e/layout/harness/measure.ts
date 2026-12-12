/**
 * What the harness reads from a page: region boxes, the content box, scrollers
 * and the document's scroll sizes (W16 §3.2). `measureInPage` runs inside the
 * browser through `page.evaluate`, so it is self-contained: no imports, no
 * module-scope references. The GladOS capture pipeline
 * (scripts/fos/parity/capture-gladOS.mjs) runs the same function with GladOS
 * selectors, so FounderOS and GladOS are measured the same way.
 */

export type Box = { x: number; y: number; w: number; h: number };

export type RegionTarget = {
  id: string;
  /** One selector, or several whose boxes are united (a GladOS region with no single element). */
  selectors: string[];
  /** Which match to take (default 0). Presence counts the first selector's matches. */
  index?: number;
};

export type MeasureSpec = {
  regions: RegionTarget[];
  /** A selector for the content box. Default: `[data-layout-content]`, else the innermost visible `main` less its padding. */
  content?: string;
  /** Count matches of each region's first selector (FounderOS presence); off for GladOS, where index picks one of many. */
  countMatches?: boolean;
};

export type RegionMeasure = {
  id: string;
  /** Elements matching the region's selector (1 is right). */
  count: number;
  visible: boolean;
  box: Box | null;
  /** Its content is clipped: it, or a descendant covering 90% of it, has overflow hidden or clip, or is a canvas or svg. */
  clipped: boolean;
  /** It, or an ancestor, is position sticky or fixed. */
  sticky: boolean;
  /** It contains (or is) `[data-state="loading"]`. */
  loading: boolean;
  /** Columns its direct children form, from the first row's width and gap. Null without visible children. */
  cols: number | null;
};

export type Scroller = {
  /** The regions containing it, innermost first. */
  regions: string[];
  /** A short description of the element (tag, classes). */
  el: string;
  scrollH: number;
  clientH: number;
};

export type Measurement = {
  url: string;
  viewport: { w: number; h: number };
  content: Box;
  contentFrom: 'selector' | 'data-layout-content' | 'main' | 'body';
  /** The main landmark's border box (everything right of the sidebar). */
  main: Box | null;
  doc: { scrollW: number; scrollH: number; innerW: number; innerH: number; clientW: number };
  page: {
    /** Content taller than the viewport. */
    tall: boolean;
    /** What scrolls the page, found by scrolling it: the document, the main landmark, or nothing. */
    scrollsBy: 'document' | 'main' | null;
  };
  /** Active vertical scrollers other than the page scroller. */
  scrollers: Scroller[];
  regions: Record<string, RegionMeasure>;
};

/** Runs in the browser. */
export function measureInPage(spec: MeasureSpec): Measurement {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const sx = window.scrollX;
  const sy = window.scrollY;
  const boxOf = (el: Element): Box => {
    const r = el.getBoundingClientRect();
    return { x: r2(r.left + sx), y: r2(r.top + sy), w: r2(r.width), h: r2(r.height) };
  };
  const union = (a: Box, b: Box): Box => {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return { x, y, w: r2(Math.max(a.x + a.w, b.x + b.w) - x), h: r2(Math.max(a.y + a.h, b.y + b.h) - y) };
  };
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const anyEl = el as Element & { checkVisibility?: (o: object) => boolean };
    if (typeof anyEl.checkVisibility === 'function') return anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };
  const describe = (el: Element) => {
    const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean).slice(0, 3);
    const dl = el.getAttribute('data-layout');
    return `${el.tagName.toLowerCase()}${cls.length ? '.' + cls.join('.') : ''}${dl ? `[data-layout="${dl}"]` : ''}`;
  };
  const padded = (el: Element): Box => {
    const b = boxOf(el);
    const cs = getComputedStyle(el);
    const pl = parseFloat(cs.paddingLeft) || 0;
    const pr = parseFloat(cs.paddingRight) || 0;
    const pt = parseFloat(cs.paddingTop) || 0;
    const pb = parseFloat(cs.paddingBottom) || 0;
    return { x: r2(b.x + pl), y: r2(b.y + pt), w: r2(b.w - pl - pr), h: r2(b.h - pt - pb) };
  };

  const mains = Array.from(document.querySelectorAll('main')).filter(visible);
  const main = mains.length ? mains[mains.length - 1] : null;
  let content: Box;
  let contentFrom: Measurement['contentFrom'];
  const declared = spec.content ? document.querySelector(spec.content) : document.querySelector('[data-layout-content]');
  if (declared && visible(declared)) {
    content = spec.content ? padded(declared) : boxOf(declared);
    contentFrom = spec.content ? 'selector' : 'data-layout-content';
  } else if (main) {
    content = padded(main);
    contentFrom = 'main';
  } else {
    content = padded(document.body);
    contentFrom = 'body';
  }

  const regions: Record<string, RegionMeasure> = {};
  const regionEls: { id: string; el: Element; depth: number }[] = [];
  const depthOf = (el: Element) => {
    let d = 0;
    for (let p = el.parentElement; p; p = p.parentElement) d++;
    return d;
  };
  for (const t of spec.regions) {
    const firstMatches = Array.from(document.querySelectorAll(t.selectors[0]!));
    const count = spec.countMatches === false ? (firstMatches[t.index ?? 0] ? 1 : 0) : firstMatches.length;
    const els: Element[] = [];
    for (const sel of t.selectors) {
      const el = document.querySelectorAll(sel)[t.index ?? 0];
      if (el) els.push(el);
    }
    const primary = els[0];
    if (!primary) {
      regions[t.id] = { id: t.id, count, visible: false, box: null, clipped: false, sticky: false, loading: false, cols: null };
      continue;
    }
    for (const el of els) regionEls.push({ id: t.id, el, depth: depthOf(el) });
    let box = boxOf(primary);
    for (const el of els.slice(1)) box = union(box, boxOf(el));
    const isVisible = els.every(visible);

    let clipped = false;
    const area = box.w * box.h;
    const covers = (el: Element) => {
      const b = boxOf(el);
      return area > 0 && b.w * b.h >= 0.9 * area;
    };
    const clips = (el: Element) => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'canvas' || tag === 'svg') return true;
      const cs = getComputedStyle(el);
      const c = (v: string) => v === 'hidden' || v === 'clip';
      return c(cs.overflowX) && c(cs.overflowY);
    };
    if (clips(primary)) clipped = true;
    else for (const d of Array.from(primary.querySelectorAll('*'))) if (covers(d) && clips(d)) { clipped = true; break; }

    let sticky = false;
    for (let p: Element | null = primary; p && p !== document.body; p = p.parentElement) {
      const pos = getComputedStyle(p).position;
      if (pos === 'sticky' || pos === 'fixed') { sticky = true; break; }
    }

    const loading = primary.matches('[data-state="loading"]') || !!primary.querySelector('[data-state="loading"]');

    let cols: number | null = null;
    const kids = Array.from(primary.children).filter(visible).map(boxOf);
    if (kids.length) {
      const top = Math.min(...kids.map((k) => k.y));
      const first = kids.filter((k) => Math.abs(k.y - top) <= 2).sort((a, b) => a.x - b.x);
      const inner = padded(primary);
      const a = first[0]!;
      if (first.length >= 2) {
        const gap = Math.max(0, first[1]!.x - (a.x + a.w));
        cols = Math.round((inner.w + gap) / (a.w + gap));
      } else {
        cols = Math.max(1, Math.round(inner.w / a.w));
      }
    }

    regions[t.id] = { id: t.id, count, visible: isVisible, box, clipped, sticky, loading, cols };
  }

  const root = document.scrollingElement || document.documentElement;
  const doc = {
    scrollW: root.scrollWidth,
    scrollH: root.scrollHeight,
    innerW: window.innerWidth,
    innerH: window.innerHeight,
    clientW: document.documentElement.clientWidth,
  };

  const scrollable = (el: Element) => {
    const cs = getComputedStyle(el);
    return (cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay') && el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0;
  };
  let scrollsBy: Measurement['page']['scrollsBy'] = null;
  const tallDoc = root.scrollHeight > window.innerHeight + 1;
  const tallMain = !!main && scrollable(main);
  // The viewport takes html's overflow, or body's when html's is visible. Hidden
  // still lets a script scroll, so the probe below can't tell on its own.
  const htmlOverflow = getComputedStyle(document.documentElement).overflowY;
  const viewportOverflow = htmlOverflow !== 'visible' ? htmlOverflow : getComputedStyle(document.body).overflowY;
  const viewportScrolls = viewportOverflow !== 'hidden' && viewportOverflow !== 'clip';
  if (tallDoc && viewportScrolls) {
    const before = window.scrollY;
    window.scrollTo(0, before + 40);
    if (window.scrollY !== before) scrollsBy = 'document';
    window.scrollTo(0, before);
  }
  if (!scrollsBy && main && tallMain) {
    const before = main.scrollTop;
    main.scrollTop = before + 40;
    if (main.scrollTop !== before) scrollsBy = 'main';
    main.scrollTop = before;
  }

  const scrollers: Scroller[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (el === main && scrollsBy === 'main') continue;
    if (!scrollable(el) || !visible(el)) continue;
    const inside = regionEls.filter((g) => g.el === el || g.el.contains(el)).sort((a, b) => b.depth - a.depth);
    const ids: string[] = [];
    for (const g of inside) if (!ids.includes(g.id)) ids.push(g.id);
    scrollers.push({ regions: ids, el: describe(el), scrollH: el.scrollHeight, clientH: el.clientHeight });
  }

  return {
    url: location.pathname + location.search,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    content,
    contentFrom,
    main: main ? boxOf(main) : null,
    doc,
    page: { tall: tallDoc || tallMain, scrollsBy },
    scrollers,
    regions,
  };
}

/** The FounderOS selectors for a set of region ids: `[data-layout="<id>"]`. */
export function founderosTargets(ids: string[]): RegionTarget[] {
  return ids.map((id) => ({ id, selectors: [`[data-layout="${id}"]`] }));
}
