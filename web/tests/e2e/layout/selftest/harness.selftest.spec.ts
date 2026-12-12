/**
 * W16-03 to W16-08: the harness self-test. A fixture page that matches its
 * record passes; each planted drift fails with a message naming the region,
 * what was expected and what was found; tolerance edges hold.
 *
 *   npx playwright test --project=layout tests/e2e/layout/selftest
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { expectLayout, layoutReport, measureLayout, type LayoutOptions, type LayoutRun } from '../harness/expect-layout.ts';
import type { CheckName, LayoutRecord } from '../harness/record.ts';
import { FIXTURE_RECORD, fixtureHtml, oneBlockHtml, recordWith, type FixtureOptions } from './fixture.ts';

async function run(page: Page, fixture: FixtureOptions | string, opts: LayoutOptions & { record?: LayoutRecord; state?: string } = {}): Promise<LayoutRun> {
  if (opts.at === 390) await page.setViewportSize({ width: 390, height: 844 });
  await page.setContent(typeof fixture === 'string' ? fixture : fixtureHtml(fixture));
  return layoutReport(page, opts.record ?? FIXTURE_RECORD, opts.state ?? 'ready', { write: 'never', ...opts });
}

const failed = (r: LayoutRun) => r.failures.map((f) => `${f.check} ${f.region ?? '(page)'}`);

/** The failure for this check and region, with a message that names the region and says what was expected and found. */
function failure(r: LayoutRun, check: CheckName, region: string | undefined, ...fragments: string[]) {
  const f = r.failures.find((x) => x.check === check && x.region === region);
  expect(f, `a ${check} failure for ${region}; got ${failed(r).join(', ') || 'none'}`).toBeTruthy();
  if (region) expect(f!.message).toContain(region);
  expect(f!.expected.length).toBeGreaterThan(0);
  expect(f!.actual.length).toBeGreaterThan(0);
  for (const s of fragments) expect(f!.message).toContain(s);
  return f!;
}

test.describe('layout harness self-test', () => {
  test('matching page passes', async ({ page }) => {
    const r = await run(page, {});
    expect(failed(r)).toEqual([]);
    // Every check ran: 1 to 10.
    expect(new Set(r.results.map((x) => x.n))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(r.measurement.content.w).toBe(1144);
  });

  test('missing region fails', async ({ page }) => {
    const r = await run(page, { edit: (h) => h.replace(/<div class="card" data-layout="st.kpis">[^<]*<\/div>/, '') });
    expect(failed(r)).toEqual(['presence st.kpis']);
    failure(r, 'presence', 'st.kpis', 'missing', '[data-layout="st.kpis"]');
  });

  test('duplicate region fails', async ({ page }) => {
    const r = await run(page, { edit: (h) => h.replace('<div class="card right-more">', '<div class="card right-more" data-layout="st.header">') });
    expect(failed(r)).toEqual(['presence st.header']);
    failure(r, 'presence', 'st.header', '2 elements', 'exactly one');
  });

  test('width 2.4 points over passes', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.note"] { width: 52.4%; }' });
    expect(failed(r)).toEqual([]);
    const w = r.results.find((x) => x.check === 'width' && x.region === 'st.note')!;
    expect(w.actual).toBe('52.40%');
  });

  test('width 2.6 points over fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.note"] { width: 52.6%; }' });
    expect(failed(r)).toEqual(['width st.note']);
    failure(r, 'width', 'st.note', '52.60% of the content box', 'expected 50.00% ± 2.5 points', 'GladOS 572 of 1144');
  });

  test('fixed out of tolerance fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.dialog"] { width: 470px; }' });
    expect(failed(r)).toEqual(['width st.dialog']);
    failure(r, 'width', 'st.dialog', 'width 470 px', 'expected 480 ± 8 px');
  });

  test('height out of tolerance fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.usage"] { height: 320px; }' });
    expect(failed(r)).toEqual(['height st.usage']);
    failure(r, 'height', 'st.usage', 'height 320 px', 'expected 294 px ± 6%');
  });

  test('height floor fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.stage"] { height: 300px; }' });
    expect(failed(r)).toEqual(['height st.stage']);
    failure(r, 'height', 'st.stage', 'at least 400 px');
  });

  test('row misalignment fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.right"] { margin-top: 30px; }' });
    expect(failed(r)).toEqual(['rows st.right']);
    failure(r, 'rows', 'st.right', 'row cols', 'spread 30 px', 'within 12 px');
  });

  test('row gap out of tolerance fails', async ({ page }) => {
    const r = await run(page, { css: '.cols { column-gap: 32px; }' });
    expect(failed(r)).toEqual(['rows st.main', 'rows st.right']);
    failure(r, 'rows', 'st.main', 'gap st.left to st.main is 32 px', 'expected 20 ± 8 px');
  });

  test('swapped columns fail', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.right"] { order: -1; }' });
    expect(failed(r)).toContain('rows st.right');
    failure(r, 'rows', 'st.right', 'not right of st.main', 'row cols runs st.left, st.main, st.right');
  });

  test('swapped order fails', async ({ page }) => {
    const r = await run(page, {
      edit: (h) => {
        const header = '<div class="card" data-layout="st.header"><h1 style="margin:0">Fixture</h1></div>';
        return h.replace(header, '').replace('<section class="card" data-layout="st.stage">', `${header}<section class="card" data-layout="st.stage">`);
      },
    });
    expect(new Set(r.failures.map((f) => f.check))).toEqual(new Set(['order']));
    failure(r, 'order', 'st.left', 'not below st.header');
  });

  test('swapped children order fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.kpis"] { order: -1; }' });
    expect(failed(r)).toEqual(['order st.kpis']);
    failure(r, 'order', 'st.kpis', 'not below st.heroes in st.main', 'expected st.heroes, st.kpis, st.usage');
  });

  test('containment fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.usage"] { position: relative; left: 30px; }' });
    expect(failed(r)).toEqual(['containment st.usage']);
    failure(r, 'containment', 'st.usage', 'sticks out of st.main by 30 px on the right');
  });

  test('overlap fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.kpis"] { margin-top: -60px; }' });
    failure(r, 'overlap', 'st.kpis', 'overlaps st.heroes by');
    expect(r.failures.every((f) => f.check === 'overlap' || f.check === 'order')).toBe(true);
  });

  test('off-centre fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.dialog"] { margin-left: calc(50% - 200px); }' });
    expect(failed(r)).toEqual(['placement st.dialog']);
    failure(r, 'placement', 'st.dialog', 'off-centre in the content box', 'left margin 372 px, right 292 px');
  });

  test('bleed short of edge fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.stage"] { width: calc(100% - 40px); }' });
    expect(failed(r)).toEqual(['placement st.stage']);
    failure(r, 'placement', 'st.stage', 'does not bleed across the content box', '40 px short on the right');
  });

  test('bleed right of the sidebar passes and fails', async ({ page }) => {
    // A full-bleed canvas leaves the flow: it floats and is out of the order.
    const record = recordWith((x) => {
      const stage = x.regions.find((g) => g.id === 'st.stage')!;
      stage.bleed = 'right-of-sidebar';
      stage.floats = true;
      x.order = x.order.filter((grp) => !grp.includes('st.stage'));
    });
    const css = '[data-layout="st.stage"] { position: fixed; left: 232px; right: 0; top: 0; bottom: 0; height: auto; margin: 0; z-index: 1; }';
    const ok = await run(page, { css }, { record });
    expect(ok.failures.filter((f) => f.region === 'st.stage')).toEqual([]);
    const short = await run(page, { css: `${css} [data-layout="st.stage"] { bottom: 60px; }` }, { record });
    failure(short, 'placement', 'st.stage', "60 px short of the window's bottom");
  });

  test('disallowed inner scroller fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.heroes"] { overflow-y: auto; } [data-layout="st.heroes"]::after { content: ""; display: block; height: 600px; }' });
    expect(failed(r)).toEqual(['scroll st.heroes']);
    failure(r, 'scroll', 'st.heroes', 'has an inner scroller', 'only st.feed may scroll inside the page');
  });

  test('allowed inner scroller passes', async ({ page }) => {
    const r = await run(page, {});
    const s = r.results.find((x) => x.check === 'scroll' && x.region === 'st.feed');
    expect(s?.ok).toBe(true);
    expect(s?.message).toContain('inner scroller allowed');
  });

  test('panning region with scroller fails', async ({ page }) => {
    const r = await run(page, { edit: (h) => h.replace('<svg viewBox', '<div style="position:absolute;inset:0;overflow-y:auto"><div style="height:2000px"></div></div><svg viewBox') });
    expect(failed(r)).toEqual(['scroll st.stage']);
    failure(r, 'scroll', 'st.stage', 'pans but contains an active scroller');
  });

  test('panning region that is not clipped fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.stage"] { overflow: visible; } [data-layout="st.stage"] svg { display: none; }' });
    expect(failed(r)).toEqual(['scroll st.stage']);
    failure(r, 'scroll', 'st.stage', 'must be clipped');
  });

  test('page that should scroll but does not fails', async ({ page }) => {
    const r = await run(page, { css: 'html, body { overflow: hidden; }' });
    expect(failed(r)).toEqual(['scroll (page)']);
    failure(r, 'scroll', undefined, 'taller than the window but does not scroll');
  });

  test('sticky region that scrolls away fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.bar"] { position: static; }' });
    expect(failed(r)).toEqual(['scroll st.bar']);
    failure(r, 'scroll', 'st.bar', 'expected sticky');
  });

  test('sideways scroll fails', async ({ page }) => {
    const r = await run(page, { edit: (h) => h.replace('</main>', '<div style="width:1600px;height:10px"></div></main>') });
    expect(failed(r)).toEqual(['sideways (page)']);
    failure(r, 'sideways', undefined, 'scrolls sideways');
  });

  test('column count fails', async ({ page }) => {
    const r = await run(page, { css: '[data-layout="st.grid"] { grid-template-columns: repeat(4, 1fr); } [data-layout="st.card"] { width: 216px; }' });
    expect(failed(r)).toEqual(['rows st.grid']);
    failure(r, 'rows', 'st.grid', '4 columns, expected 5');
  });

  test('every failure is reported at once', async ({ page }) => {
    const html = fixtureHtml({
      css: '[data-layout="st.note"] { width: 56%; } [data-layout="st.dialog"] { margin-left: 0; }',
      edit: (h) => h.replace(/<div class="card" data-layout="st.kpis">[^<]*<\/div>/, ''),
    });
    await page.setContent(html);
    const err = await expectLayout(page, FIXTURE_RECORD, 'ready', { write: 'never' }).then(
      () => null,
      (e: Error) => e,
    );
    expect(err).toBeTruthy();
    expect(err!.message).toContain('st › ready: 3 of');
    for (const s of ['[1 presence] st.kpis: missing', '[2 width] st.note: width 56.00%', '[8 placement] st.dialog: off-centre']) expect(err!.message).toContain(s);
  });

  test('pending record reports without throwing', async ({ page }) => {
    const record = recordWith((x) => {
      x.status = 'pending';
    });
    await page.setContent(fixtureHtml({ css: '[data-layout="st.note"] { width: 60%; }' }));
    const r = await expectLayout(page, record, 'ready', { write: 'never' });
    expect(failed(r)).toEqual(['width st.note']);
  });
});

test.describe('layout harness self-test: empty and not-set-up states (W16-04)', () => {
  async function readyRun(page: Page) {
    await page.setContent(fixtureHtml({}));
    return measureLayout(page, FIXTURE_RECORD);
  }

  test('empty collapsed to one block fails', async ({ page }) => {
    const ready = await readyRun(page);
    const r = await run(page, oneBlockHtml(), { state: 'empty', ready });
    const missing = r.failures.filter((f) => f.check === 'presence').map((f) => f.region);
    expect(missing.sort()).toEqual(FIXTURE_RECORD.regions.map((g) => g.id).sort());
    failure(r, 'presence', 'st.usage', 'missing');
  });

  test('empty with the same regions passes', async ({ page }) => {
    const ready = await readyRun(page);
    const r = await run(page, { empty: true }, { state: 'empty', ready });
    expect(failed(r)).toEqual([]);
    expect(r.results.some((x) => x.message.includes('as in ready'))).toBe(true);
  });

  test('empty with a collapsed card fails', async ({ page }) => {
    const ready = await readyRun(page);
    const r = await run(page, { empty: true, css: '[data-layout="st.left"] { height: 60px; }' }, { state: 'empty', ready });
    expect(failed(r)).toEqual(['height st.left']);
    failure(r, 'height', 'st.left', 'is 10% of its ready height', 'expected at least 50%');
  });

  test('empty with a narrowed card fails', async ({ page }) => {
    const ready = await readyRun(page);
    const r = await run(page, { empty: true, css: '[data-layout="st.dialog"] { width: 300px; }' }, { state: 'empty', ready });
    expect(failed(r)).toEqual(['width st.dialog', 'width st.dialog']);
    expect(r.failures.map((f) => f.message)).toEqual([
      'st.dialog: width 300 px, expected 480 ± 8 px (fixed)',
      'st.dialog: width 300 px in empty, expected 480 ± 8 px as in ready',
    ]);
  });
});

test.describe('layout harness self-test: 390 (W16-05)', () => {
  test('390 single column passes', async ({ page }) => {
    const r = await run(page, {}, { at: 390 });
    expect(failed(r)).toEqual([]);
    expect(new Set(r.results.map((x) => x.check))).toEqual(new Set(['presence', 'sideways', 'order@390', 'column@390']));
    // No width checks at 390.
    expect(r.results.some((x) => x.check === 'width')).toBe(false);
  });

  test('390 wrong order fails', async ({ page }) => {
    const r = await run(page, { css: '@media (max-width: 600px) { [data-layout="st.main"] { order: 0; } }' }, { at: 390 });
    expect(failed(r)).toContain('order@390 st.left');
    failure(r, 'order@390', 'st.left', 'not below st.main at 390', 'expected order st.header, st.main, st.left, st.right');
  });

  test('390 sideways scroll fails', async ({ page }) => {
    const r = await run(page, { css: '@media (max-width: 600px) { [data-layout="st.dialog"] { width: 480px; } }' }, { at: 390 });
    expect(failed(r)).toEqual(['sideways (page)']);
    failure(r, 'sideways', undefined, 'scrolls sideways');
  });

  test('390 two columns fails', async ({ page }) => {
    const r = await run(page, { css: '@media (max-width: 600px) { .cols { display: grid; grid-template-columns: 1fr 1fr; } [data-layout="st.main"] { order: 0; } }' }, { at: 390 });
    failure(r, 'column@390', 'st.main', 'out of the single column');
  });
});

test.describe('layout harness self-test: report and content box', () => {
  test('report written with both boxes', async ({ page }, testInfo) => {
    await page.setContent(fixtureHtml({ css: '[data-layout="st.note"] { width: 60%; }' }));
    const dir = testInfo.outputPath('layout');
    const r = await layoutReport(page, FIXTURE_RECORD, 'ready', { reportDir: dir });
    expect(r.reportFile).toBe(`${dir}/st--ready.html`);
    const html = readFileSync(r.reportFile!, 'utf8');
    expect(html).toContain('data:image/png;base64,');
    expect(html).toMatch(/<rect data-box="expected" data-region="st.note" class="expected bad"/);
    expect(html).toMatch(/<rect data-box="actual" data-region="st.note" class="actual bad"/);
    expect(html).toContain('stroke-dasharray: 6 4');
    const rows = html.match(/<tr class="(pass|fail|skip)">/g) ?? [];
    expect(rows.length).toBe(r.results.length);
    expect(html).toContain('st.note: width 60.00% of the content box');
  });

  test('no report when every check passes', async ({ page }, testInfo) => {
    await page.setContent(fixtureHtml({}));
    const r = await layoutReport(page, FIXTURE_RECORD, 'ready', { reportDir: testInfo.outputPath('layout') });
    expect(r.ok).toBe(true);
    expect(r.reportFile).toBeUndefined();
  });

  test('a declared content box is used for shares', async ({ page }) => {
    // A screen declares its own content box: shares follow it, not main. At 900 px
    // against main's 1144, every fluid share would be off by far more than 2.5 points.
    const record = recordWith((x) => {
      const card = x.regions.find((g) => g.id === 'st.card')!;
      delete card.w;
      delete card.fixed;
    });
    const css = 'main { padding: 0; } .wrap { margin: 28px 154px 0 154px; }';
    const r = await run(
      page,
      { css, edit: (h) => h.replace('<main>', '<main><div class="wrap" data-layout-content>').replace('</main>', '</div></main>') },
      { record },
    );
    expect(r.measurement.contentFrom).toBe('data-layout-content');
    expect(r.measurement.content.w).toBe(900);
    expect(failed(r)).toEqual([]);
  });

  test('waits for loading regions to settle', async ({ page }) => {
    await page.setContent(
      fixtureHtml({
        css: '[data-layout="st.usage"][data-state="loading"] { height: 40px; }',
        edit: (h) =>
          h
            .replace('<div class="card" data-layout="st.usage">', '<div class="card" data-layout="st.usage" data-state="loading">')
            .replace('</body>', '<script>setTimeout(() => document.querySelector(\'[data-layout="st.usage"]\').removeAttribute("data-state"), 600)</script></body>'),
      }),
    );
    const r = await layoutReport(page, FIXTURE_RECORD, 'ready', { write: 'never' });
    expect(failed(r)).toEqual([]);
    expect(r.measurement.regions['st.usage']!.box!.h).toBe(294);
  });
});
