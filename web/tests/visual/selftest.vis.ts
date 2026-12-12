/**
 * The self-test (W03-22, §5.5): each probe must catch a defect planted by the
 * test (a style tag or an init script, never built into the app), and the
 * avatar exclusion must let exactly the marked element through. It runs
 * before any real route (the visual-dom and visual-frames projects depend on
 * it).
 */
import { expect, test, type Browser } from '@playwright/test';
import { enumerateTriggers } from './crawl';
import { CONTEXT, MODES, closePopupWindows, freshPage, load, open, prepare, runTrigger, type Ground } from './harness';
import { AVATAR } from './probes/exclusions';
import { MIN_SIZES, fitFindings } from './probes/fit';
import { blankCanvasFrames } from './probes/canvas';
import { PIXEL_FAIL, startScreencast } from './probes/pixels';
import { resizePassTo } from './probes/resize';
import { pixelRun, saveEvidence, withPlant, type Plant } from './probes/run';
import { damageWithin, fullViewport, ignoreDamageIn, traced } from './probes/trace';
import { ratchet, ratchetMessage, writePart, type Finding } from './report';
import { VIS_ROUTES, type VisRoute } from './routes';

const R = (p: string) => VIS_ROUTES.find((r) => r.pattern === p)!;
const connections = R('/connections');
const agents = R('/agents');
const settings = R('/settings');

/** The attribute behind AVATAR, for plants that build a marked element. */
const AVATAR_ATTR = AVATAR.slice(1, -1);

// ---- the plants (§5.5) ----
const DIM: Plant = {
  style: `@keyframes vis-plant-dim { 0%, 100% { opacity: 1 } 50% { opacity: .55 } }
:root:has([data-glass=float]:not(.glass-scrim)) .glass-face:not([data-glass=float] *) { animation: vis-plant-dim 240ms ease-in-out 1 !important; }`,
};
const FROST_POP: Plant = {
  // Since kit v1.1.0 (L-W03-1) faces carry no frost, so the plant is the same defect the other way: every face
  // outside the popup takes a frost while it is open (the scrim lock's twin)
  style: `:root:has([data-glass=float]) .glass-face:not([data-glass=float] *) { -webkit-backdrop-filter: blur(2px) !important; backdrop-filter: blur(2px) !important; }`,
};
const BOUNCE: Plant = {
  // the original defect: the tab list rises 14 px again on every tab switch, whether it stays mounted or remounts
  script: `(() => {
  const rise = (t) => { if (t.__visRose) return; t.__visRose = true; t.animate([{ translate: '0 14px' }, { translate: '0 0' }], { duration: 560, easing: 'cubic-bezier(.2,.8,.2,1)' }); };
  let armed = 0;
  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element) || !e.target.closest('[role=tab]')) return;
    armed = performance.now();
    setTimeout(() => document.querySelectorAll('main [role=tablist]').forEach(rise), 30);
  }, true);
  new MutationObserver(() => {
    if (performance.now() - armed > 1500) return;
    document.querySelectorAll('main [role=tablist]').forEach(rise);
  }).observe(document, { childList: true, subtree: true });
})();`,
};
const SHIFT: Plant = {
  script: `new MutationObserver(() => {
  if (document.querySelector('[data-vis-plant-shift]')) return;
  if (!document.querySelector('[role=dialog], [role=menu], [role=listbox], [data-slot=popover-content], [data-slot=sheet-content]')) return;
  const page = document.querySelector('main [data-slot=page]');
  if (!page) return;
  const b = document.createElement('div');
  b.setAttribute('data-vis-plant-shift', '');
  b.style.height = '40px';
  page.prepend(b);
}).observe(document, { childList: true, subtree: true });`,
};
const CLIP: Plant = { style: `:has(> .glass-face) { overflow: hidden !important; }` };
/** Keep `make()`'s element inside the first match of `host`, re-inserting it whenever the app replaces the host. */
const ensure = (host: string, id: string, make: string, where: 'append' | 'prepend' = 'append') => `(() => {
  const put = () => {
    const h = document.querySelector(${JSON.stringify(host)});
    if (!h || h.querySelector('#${id}')) return;
    const el = (${make})();
    el.id = '${id}';
    h.${where}(el);
  };
  new MutationObserver(put).observe(document, { childList: true, subtree: true });
})();`;
const dot = (marked: boolean, where: 'topbar' | 'main') =>
  ensure(
    where === 'topbar' ? '[data-slot=app-topbar]' : 'main [data-slot=page-header]',
    'vis-plant-dot',
    `() => {
      const wrap = document.createElement('span');
      ${marked ? `wrap.setAttribute('${AVATAR_ATTR}', '');` : ''}
      wrap.style.cssText = 'position:relative;display:inline-block;width:6px;height:6px;margin:4px';
      const d = document.createElement('span');
      d.style.cssText = 'position:absolute;inset:0;border-radius:9px;background:currentColor';
      d.animate([{ filter: 'brightness(1)' }, { filter: 'brightness(1.8)' }, { filter: 'brightness(1)' }], { duration: 1200, iterations: Infinity });
      wrap.append(d);
      return wrap;
    }`,
  );
const WIDE: Plant = {
  script: ensure('main [data-slot=page]', 'vis-plant-wide', `() => { const w = document.createElement('div'); w.style.cssText = 'width:1100px;height:12px;flex:none'; return w; }`),
};
const BLANK_CANVAS: Plant = {
  script: ensure(
    'main [data-slot=page]',
    'vis-plant-canvas',
    `() => {
      const c = document.createElement('canvas');
      c.width = 240; c.height = 140;
      c.style.cssText = 'display:block;width:240px;height:140px';
      const g = c.getContext('2d');
      const draw = () => { for (let y = 0; y < 140; y += 20) for (let x = 0; x < 240; x += 20) { g.fillStyle = ((x + y) / 20) % 2 ? '#f0c040' : '#2050a0'; g.fillRect(x, y, 20, 20); } };
      draw();
      let n = 0;
      addEventListener('resize', () => { n++; if (n === 6) { g.fillStyle = '#000'; g.fillRect(0, 0, 240, 140); } else if (n === 7) draw(); });
      return c;
    }`,
    'prepend',
  ),
};

/** Fresh page per trigger, as the real runs do, with the plant in. */
async function planted(browser: Browser, route: VisRoute, ground: Ground, key: string, plant: Plant) {
  const f = await freshPage(browser, route, { ground });
  try {
    return await runTrigger(f.page, route, { key }, await withPlant(f.page, plant));
  } finally {
    await f.close();
  }
}

async function popupTriggers(browser: Browser, route: VisRoute, ground: Ground) {
  const context = await browser.newContext(CONTEXT);
  const page = await context.newPage();
  try {
    await open(page, route, { ground });
    return (await enumerateTriggers(page)).filter((t) => !t.skip && t.popup);
  } finally {
    await context.close();
  }
}

for (const route of [connections, agents]) {
  for (const mode of MODES) {
    test(`plant: a flash on non-modal overlays · ${route.pattern} · ${mode} · pixels catch every one at >= 0.3 %`, async ({ browser }, info) => {
      const t0 = Date.now();
      const scored: { key: string; score: number }[] = [];
      for (const t of await popupTriggers(browser, route, mode)) {
        const r = await pixelRun(browser, route, { ground: mode }, t.key, DIM);
        const p = r.run.probes;
        if (!p || !p.newPopups.length || p.modal || p.shift > 0.001) continue;
        scored.push({ key: t.key, score: Math.round(r.score.score * 1e5) / 1e3 });
        if (r.score.score < 0.003) saveEvidence(`selftest-dim-${route.pattern}-${mode}-${t.key}`, r);
      }
      writePart(info, { route: `selftest:dim${route.pattern}`, mode, probes: ['pixels'], findings: [], known: [], stale: [], measures: { scored } }, t0);
      expect(scored.length, 'non-modal overlays found').toBeGreaterThan(1);
      expect(scored.filter((s) => s.score < 0.3), 'plants scored under 0.3 %').toEqual([]);
    });
  }
}

test('plant: every face changes its frost under a popup · frost change catches every overlay trigger', async ({ browser }) => {
  const missed: string[] = [];
  let overlays = 0;
  for (const t of await popupTriggers(browser, connections, 'grey')) {
    const r = await planted(browser, connections, 'grey', t.key, FROST_POP);
    if (!r.probes?.newPopups.length) continue;
    overlays++;
    if (!r.probes.frostChanged.length) missed.push(t.key);
  }
  expect(overlays).toBeGreaterThan(2);
  expect(missed).toEqual([]);
});

test('plant: the tab list replays a 14 px rise · bounce catches every Settings tab switch', async ({ browser }) => {
  const context = await browser.newContext(CONTEXT);
  const page = await context.newPage();
  await open(page, settings, { ground: 'grey' });
  // a switch is a click on a tab that isn't the open one
  const open_ = new Set((await page.locator('main [role=tab][aria-selected=true]').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim()));
  const tabs = (await enumerateTriggers(page)).filter((t) => t.role === 'tab' && t.landmark === 'main' && !open_.has(t.name));
  await context.close();
  expect(tabs.length).toBeGreaterThan(5);
  const missed: string[] = [];
  for (const t of tabs) {
    const r = await planted(browser, settings, 'grey', t.key, BOUNCE);
    if (!r.probes?.bounced.some((b) => b.landmark.includes('tablist') && b.excursion >= 10)) missed.push(t.key);
  }
  expect(missed).toEqual([]);
});

test('plant: a 40 px block above the page when a popup opens · layout shift catches every overlay trigger', async ({ browser }) => {
  const missed: string[] = [];
  let overlays = 0;
  for (const t of await popupTriggers(browser, connections, 'grey')) {
    const r = await planted(browser, connections, 'grey', t.key, SHIFT);
    if (!r.probes?.newPopups.length) continue;
    overlays++;
    if (!(r.probes.shift > 0.01)) missed.push(`${t.key} (${r.probes.shift})`);
  }
  expect(overlays).toBeGreaterThan(2);
  expect(missed).toEqual([]);
});

for (const route of [connections, R('/')]) {
  test(`plant: overflow hidden on every card's parent · ${route.pattern} · clip fails every affected card`, async ({ page }) => {
    await prepare(page, route, { ground: 'white' });
    closePopupWindows(page.context());
    await withPlant(page, CLIP);
    await load(page, route);
    await page.addStyleTag({ content: CLIP.style! });
    await page.waitForTimeout(200);
    const clips = await page.evaluate(() => window.__vis.clip());
    // affected: a rendered card with a drop shadow whose bottom 2 px (at least) leaves its parent's padding box
    const affected = await page.evaluate(() =>
      [...document.querySelectorAll('.glass-face, .glass-hero')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const p = el.parentElement!;
          const pr = p.getBoundingClientRect();
          if (r.width < 1 || r.height < 1 || el.closest('[role=dialog]') || (el as HTMLElement).checkVisibility?.() === false) return false;
          // a fixed or absolute card escapes a static parent's overflow (CSS containing blocks), so the plant can't cut it
          const pos = getComputedStyle(el).position;
          if (pos === 'fixed' || pos === 'absolute') return false;
          // a visible drop: a non-inset shadow whose colour isn't transparent and that reaches past the box
          const drop = getComputedStyle(el)
            .boxShadow.split(/,(?![^(]*\))/)
            .some((seg) => {
              if (/inset/.test(seg)) return false;
              const colour = seg.match(/^\s*[a-z-]+\([^)]*\)/i)?.[0] ?? '';
              if (/(\/\s*0\s*\)|,\s*0\s*\))$/.test(colour.trim())) return false;
              const [, y = 0, blur = 0, spread = 0] = [...seg.slice(colour.length).matchAll(/(-?\d*\.?\d+)px/g)].map((m) => Number(m[1]));
              return blur + spread + y > 1;
            });
          const T = pr.top + p.clientTop;
          return drop && r.bottom + 2 > T + p.clientHeight;
        })
        .map((el) => window.__vis.desc(el)),
    );
    expect(affected.length).toBeGreaterThan(0);
    const flagged = new Set(clips.map((c) => c.widget));
    expect(affected.filter((a) => !flagged.has(a)), 'affected cards the clip probe missed').toEqual([]);
  });
}

async function idleOf(browser: Browser, route: VisRoute, plant: Plant) {
  const context = await browser.newContext(CONTEXT);
  const page = await context.newPage();
  try {
    await prepare(page, route, { ground: 'grey' });
    await withPlant(page, plant);
    await load(page, route);
    const ignored = await ignoreDamageIn(page, AVATAR);
    const s = await traced(browser, page, () => page.waitForTimeout(2000));
    const outside = s.damage.filter((d) => d.width > 0 && !ignored.some((r) => damageWithin(d, r)));
    return { drawn: s.drawn, counted: outside.length, full: s.damage.filter((d) => fullViewport(d, { width: 1400, height: 900 })).length, sample: s.damage.slice(0, 3) };
  } finally {
    await context.close();
  }
}

test('plant: an infinite brightness loop on a 6 px dot in the top bar · idle fails the route', async ({ browser }) => {
  const r = await idleOf(browser, connections, { script: dot(false, 'topbar') });
  // research 05 saw the bell's dot redraw the whole window; the idle verdict fails on the frame count either way
  test.info().annotations.push({ type: 'idle plant', description: `${r.counted} frames, ${r.full} whole-viewport, damage ${JSON.stringify(r.sample)}` });
  expect(r.counted, 'frames drawn in 2 s').toBeGreaterThanOrEqual(40);
});

test(`avatar control: the same loop inside ${AVATAR} passes idle; without the marker it fails`, async ({ browser }) => {
  const inside = await idleOf(browser, connections, { script: dot(true, 'main') });
  const outside = await idleOf(browser, connections, { script: dot(false, 'main') });
  expect(outside.counted, 'unmarked loop: frames counted').toBeGreaterThan(1);
  expect(inside.counted, 'marked loop: frames counted outside the avatar').toBeLessThanOrEqual(1);
  expect(inside.full).toBe(0);
});

test(`avatar control: the loop inside ${AVATAR} passes the pixel probe`, async ({ browser }) => {
  const t = (await popupTriggers(browser, connections, 'grey')).find((x) => x.key === 'topbar:button:Appearance') ?? (await popupTriggers(browser, connections, 'grey'))[0]!;
  const r = await pixelRun(browser, connections, { ground: 'grey' }, t.key, { script: dot(true, 'main') });
  expect(r.score.score).toBeLessThanOrEqual(PIXEL_FAIL);
});

test('plant: an element 1,100 px wide in main · fit fails at every minimum size', async ({ page }) => {
  await prepare(page, connections, { ground: 'grey' });
  await withPlant(page, WIDE);
  const missed: string[] = [];
  for (const size of MIN_SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await load(page, connections);
    const f = await fitFindings(page);
    if (!f.some((x) => x.check === 'page scrolls sideways' || x.check === 'past the right edge')) missed.push(`${size.width}x${size.height}`);
  }
  expect(missed).toEqual([]);
});

test('plant: a canvas blank for one frame during the resize pass · resize fails', async ({ page }) => {
  await prepare(page, connections, { ground: 'grey' });
  await withPlant(page, BLANK_CANVAS);
  await load(page, connections);
  const steps: { t: number; canvases: { x: number; y: number; width: number; height: number }[] }[] = [];
  const sc = await startScreencast(page, { rate: 1 });
  await resizePassTo(page, 1024, async () => {
    steps.push({ t: Date.now() / 1000, canvases: await page.evaluate(() => window.__vis.rects('canvas')) });
    const before = sc.count();
    for (let i = 0; i < 10 && sc.count() === before; i++) await page.waitForTimeout(15);
  });
  const frames = await sc.stop();
  const at = (t: number) => [...steps].reverse().find((x) => x.t <= t + 0.05)?.canvases ?? [];
  expect(blankCanvasFrames(frames, at)).toBeGreaterThan(0);
});

/** Every popup trigger plus everything in the top bar (the bell's modal sheet among them). */
async function shellAndPopupTriggers(browser: Browser, route: VisRoute, ground: Ground) {
  const context = await browser.newContext(CONTEXT);
  const page = await context.newPage();
  try {
    await open(page, route, { ground });
    return (await enumerateTriggers(page)).filter((t) => !t.skip && (t.popup || t.landmark === 'topbar'));
  } finally {
    await context.close();
  }
}

test('negative control: no plant · the top bar and popup triggers on Connections fail only as listed', async ({ browser }, info) => {
  const t0 = Date.now();
  const findings: Finding[] = [];
  const keys: string[] = [];
  for (const t of await shellAndPopupTriggers(browser, connections, 'grey')) {
    const r = await planted(browser, connections, 'grey', t.key, {});
    const p = r.probes;
    if (!p) continue;
    keys.push(t.key);
    if (p.newPopups.length && p.frostChanged.length) findings.push({ probe: 'frost-change', route: connections.pattern, mode: 'grey', trigger: t.key, detail: `${p.frostChanged.length} changed` });
    if (p.newClips.length) findings.push({ probe: 'clip', route: connections.pattern, mode: 'grey', trigger: t.key, detail: `${p.newClips.length} newly cut` });
    if (p.bounced.length) findings.push({ probe: 'bounce', route: connections.pattern, mode: 'grey', trigger: t.key, detail: 'bounce' });
    if (p.newPopups.length && p.shift > 0.01) findings.push({ probe: 'layout-shift', route: connections.pattern, mode: 'grey', trigger: t.key, detail: `shift ${p.shift}` });
  }
  const res = ratchet(findings, { probes: ['frost-change', 'bounce', 'layout-shift', 'clip'], route: connections.pattern, mode: 'grey', triggers: (k) => keys.includes(k) });
  writePart(info, { route: 'selftest:negative', mode: 'grey', probes: ['frost-change', 'bounce', 'layout-shift', 'clip'], findings, known: res.known.map((f) => f.trigger), stale: [], measures: { keys, known: res.known.length } }, t0);
  expect(keys.length, 'triggers exercised').toBeGreaterThan(4);
  expect(res.unexpected, ratchetMessage(res)).toEqual([]);
});
