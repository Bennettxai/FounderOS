/**
 * W08-01, W08-02, W08-24: the Blueprint's full bleed and its floating chrome
 * against W08 §5's record, at 1440 x 900, 1280 x 800 and W02's minimum window
 * at zoom 100%, 125% and 150% (1024 x 700, 819 x 560 and 683 x 467 CSS px).
 *
 * The generated `blueprint.spec.ts` runs W16's harness on the record; this
 * file holds the W08-specific rules the harness has no vocabulary for:
 * insets from the canvas, the centred group, the ask bar's width rule, the
 * second chrome row, and no two chrome boxes touching.
 */
import { expect, test, type Page } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';

type Box = { x: number; y: number; w: number; h: number };
const record = loadRecord('blueprint');

const SIZES = [
  { width: 1440, height: 900, name: '1440x900' },
  { width: 1280, height: 800, name: '1280x800' },
  { width: 1024, height: 700, name: 'min 100%' },
  { width: 819, height: 560, name: 'min 125%' },
  { width: 683, height: 467, name: 'min 150%' },
] as const;

const INSET = 4;
const CENTRE = 8;

async function boxes(page: Page) {
  return page.evaluate(() => {
    const get = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    const main = document.querySelector('main')!.getBoundingClientRect();
    const bar = document.querySelector('[data-slot="app-topbar"]')?.getBoundingClientRect();
    return {
      main: { x: main.x, y: bar ? bar.bottom : main.y, w: main.width, h: window.innerHeight - (bar ? bar.bottom : main.y) },
      canvas: get('[data-layout="blueprint.canvas"]')!,
      title: get('[data-layout="blueprint.title"]')!,
      views: get('[data-layout="blueprint.views"]')!,
      search: get('[data-layout="blueprint.search"]')!,
      actions: get('[data-layout="blueprint.actions"]')!,
      fit: get('[data-testid="bp-fit-all"]')!,
      trace: get('[data-testid="bp-trace-chain"]')!,
      legend: get('[data-layout="blueprint.legend"]')!,
      zoom: get('[data-layout="blueprint.zoom"]')!,
      zin: get('[data-testid="bp-zoom-in"]')!,
      zout: get('[data-testid="bp-zoom-out"]')!,
      pct: get('[data-testid="bp-zoom-pct"]')!,
      ask: get('[data-layout="blueprint.ask"]')!,
      operator: get('[data-layer="spine"] [data-shape="operator"]'),
      rows: document.querySelector('[data-testid="bp-page"]')!.getAttribute('data-chrome-rows'),
      chips: [...document.querySelectorAll('[data-testid="bp-legend"] [data-slot="chip"]')].map((e) => Math.round(e.getBoundingClientRect().top)),
    };
  });
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const intersects = (a: Box, b: Box) => a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;

for (const size of SIZES) {
  test(`blueprint chrome at ${size.name}`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await openState(page, record, 'ready');
    await expect(page.locator('[data-layer="spine"] [data-shape="operator"]')).toBeAttached();
    await page.waitForTimeout(300);
    const b = await boxes(page);
    const c = b.canvas;
    const problems: string[] = [];
    const check = (ok: boolean, what: string) => {
      if (!ok) problems.push(what);
    };

    // W08-01: the canvas is the main region under the top bar, edge to edge.
    check(near(c.x, b.main.x, 1) && near(c.w, b.main.w, 1) && near(c.y, b.main.y, 1) && near(c.h, b.main.h, 1), `canvas ${JSON.stringify(c)} is not the main region ${JSON.stringify(b.main)}`);

    // §5: the title block, top left.
    check(near(b.title.x - c.x, 18, INSET) && near(b.title.y - c.y, 6, INSET), `title at ${b.title.x - c.x}, ${b.title.y - c.y}, expected 18, 6`);
    // Levels and search: one group centred on the canvas, levels first.
    const group = { x: b.views.x, y: Math.min(b.views.y, b.search.y), w: b.search.x + b.search.w - b.views.x, h: Math.max(b.views.h, b.search.h) };
    check(near(group.x + group.w / 2, c.x + c.w / 2, CENTRE), `levels and search centre ${group.x + group.w / 2 - c.x}, canvas centre ${c.w / 2}`);
    check(b.search.x >= b.views.x + b.views.w, 'search is not after the levels');
    check(near(b.views.w, 300, 30) && near(b.views.h, 34, 4), `levels ${b.views.w} x ${b.views.h}, expected 300 x 34`);
    const twoRows = b.rows === '2';
    check(near(b.views.y - c.y, twoRows ? 64 : 18, INSET), `levels top ${b.views.y - c.y}, expected ${twoRows ? 64 : 18}`);
    // W08-24: one row only while the group stays 12 px clear of the title block and of Fit and Trace.
    const clear = group.x >= b.title.x + b.title.w + 12 && group.x + group.w <= b.actions.x - 12;
    if (!twoRows) check(clear, 'the centred group comes within 12 px of the title or the actions but stayed on one row');
    // Fit, then Trace the chain (right-most), top right.
    check(near(c.x + c.w - (b.actions.x + b.actions.w), 18, INSET) && near(b.actions.y - c.y, 21, INSET), `actions inset right ${c.x + c.w - (b.actions.x + b.actions.w)}, top ${b.actions.y - c.y}`);
    check(b.trace.x > b.fit.x, 'Trace the chain is not right-most');
    check(near(b.trace.h, 28, 3) && near(b.fit.h, 28, 3), `Fit and Trace are ${b.fit.h} and ${b.trace.h} tall, expected 28`);
    // The legend: under the header, one row, its right edge on the search field's.
    check(near(b.legend.x - c.x, 18, INSET) && near(b.legend.y - c.y, twoRows ? 106 : 76, INSET), `legend at ${b.legend.x - c.x}, ${b.legend.y - c.y}`);
    check(near(b.legend.x + b.legend.w, b.search.x + b.search.w, INSET), `legend right ${b.legend.x + b.legend.w}, search right ${b.search.x + b.search.w}`);
    check(near(b.legend.h, 24, 3) && new Set(b.chips).size === 1, `legend is ${b.legend.h} tall over ${new Set(b.chips).size} rows`);
    // The zoom stack, bottom left: +, -, % top to bottom.
    check(near(b.zoom.x - c.x, 18, INSET) && near(c.y + c.h - (b.zoom.y + b.zoom.h), 15, INSET), `zoom stack at ${b.zoom.x - c.x}, bottom ${c.y + c.h - (b.zoom.y + b.zoom.h)}`);
    check(b.zin.y < b.zout.y && b.zout.y < b.pct.y, 'zoom stack order');
    check(near(b.zoom.w, 28, 3), `zoom stack ${b.zoom.w} wide`);
    // The ask bar: centred, bottom inset 18, min(758, canvas - 360) wide, about 92 tall.
    const askW = Math.max(300, Math.min(758, c.w - 360));
    check(near(b.ask.x + b.ask.w / 2, c.x + c.w / 2, CENTRE), `ask bar centre off by ${b.ask.x + b.ask.w / 2 - (c.x + c.w / 2)}`);
    check(near(c.y + c.h - (b.ask.y + b.ask.h), 18, INSET), `ask bar bottom inset ${c.y + c.h - (b.ask.y + b.ask.h)}`);
    check(Math.abs(b.ask.w - askW) <= askW * 0.1, `ask bar ${b.ask.w} wide, expected ${askW}`);
    check(Math.abs(b.ask.h - 92) <= 92 * 0.1, `ask bar ${b.ask.h} tall, expected 92`);
    // Nothing overlaps, and everything sits inside the canvas.
    const chrome: [string, Box][] = [
      ['title', b.title],
      ['levels', b.views],
      ['search', b.search],
      ['actions', b.actions],
      ['legend', b.legend],
      ['zoom', b.zoom],
      ['ask', b.ask],
    ];
    for (let i = 0; i < chrome.length; i++) {
      const [n, r] = chrome[i];
      check(r.x >= c.x - 1 && r.y >= c.y - 1 && r.x + r.w <= c.x + c.w + 1 && r.y + r.h <= c.y + c.h + 1, `${n} runs out of the canvas`);
      for (let j = i + 1; j < chrome.length; j++) check(!intersects(r, chrome[j][1]), `${n} overlaps ${chrome[j][0]}`);
    }
    // The page never scrolls sideways or down.
    const doc = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, h: document.scrollingElement!.scrollHeight, iw: innerWidth, ih: innerHeight }));
    check(doc.w <= doc.iw && doc.h <= doc.ih, `the page scrolls: ${doc.w} x ${doc.h} in ${doc.iw} x ${doc.ih}`);
    // §5 canvas content: the operator's top in the upper 25% of the canvas on the first frame.
    if (size.width >= 1024) check(!!b.operator && b.operator.y - c.y <= c.h * 0.25 && b.operator.y >= c.y, `operator top at ${b.operator ? b.operator.y - c.y : 'none'} of ${c.h}`);
    expect(problems, problems.join('\n')).toEqual([]);
  });
}

test('the chrome takes a second row when the centred group would come within 12 px', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openState(page, record, 'ready');
  await expect(page.getByTestId('bp-page')).toHaveAttribute('data-chrome-rows', '1');
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(page.getByTestId('bp-page')).toHaveAttribute('data-chrome-rows', '2');
});
