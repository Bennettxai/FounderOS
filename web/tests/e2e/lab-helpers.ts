import { test, type Page } from '@playwright/test';
import { describeFailures } from './layout/harness/checks.ts';
import { layoutReport, measureLayout } from './layout/harness/expect-layout.ts';
import type { Measurement } from './layout/harness/measure.ts';
import { parseRecord, stateDef, stateNames, type LayoutRecord } from './layout/harness/record.ts';
import { openState } from './layout/harness/spec.ts';
import type { MockApiOptions } from './mock-api';
import { withLab, type LabMockOptions } from './mocks/lab';

/** The service (contentlab) and the Apify key are set up; every other connection is Not set up. */
export const LAB_KEYED: MockApiOptions = { connections: 'not_set_up', connectionsOptions: { states: { contentlab: 'live', apify: 'live' } } };

/** The service runs but there is no Apify key: the fork answers its `blocked` world. */
export const LAB_NO_APIFY: MockApiOptions = { connections: 'not_set_up', connectionsOptions: { states: { contentlab: 'live' } } };

export const labOptions = (lab: LabMockOptions = {}, base: MockApiOptions = LAB_KEYED) => withLab(lab, base);

/** Fixture ids (services/content-lab fixture worlds: fid(kind, n)). */
export const LAB_IDS = {
  post1: '00000000-0000-4000-8002-000000000001',
  post22: '00000000-0000-4000-8002-000000000022',
  event1: '00000000-0000-4000-8007-000000000001',
  event2: '00000000-0000-4000-8007-000000000002',
  idea1: '00000000-0000-4000-8003-000000000001',
  script1: '00000000-0000-4000-8005-000000000001',
  test1: '00000000-0000-4000-8006-000000000001',
} as const;

export const LAB_API = '/api/v1/fos/lab';

/**
 * W10's own layout records (§5, the redesigned pages) on W16's harness: built
 * here from the spec's widths and ratios at its 1144 px content box (fluid
 * regions are checked as shares of the box), parsed by the harness's schema,
 * then measured in the `layout` project like any parity record. A state that
 * `keeps` another is measured against it (SPEC §3.3).
 */
type Region = { id: string; w?: number; h?: number; row?: string; fixed?: boolean | 'w' | 'h'; h_min?: number; parent?: string; states?: string[]; cols?: number; note?: string };
export function labRecord(r: {
  screen: string;
  route: string;
  regions: Region[];
  order: string[][];
  gaps?: Record<string, number>;
  states?: Record<string, { mock: string; keeps?: string; path?: string }>;
  inner?: string[];
  note: string;
}): Record<string, unknown> {
  return {
    screen: r.screen,
    owner: 'W10',
    route: r.route,
    phase: 'P4',
    status: 'enforced',
    source: { glados_sha: '35231b1b2', measured: '2026-11-24', captures: ['lab--full.png'], measures: 'spec/v2/workstreams/W10-content-lab.md §5' },
    viewport: { w: 1440, h: 900 },
    content: { w: 1144 },
    states: r.states ?? { ready: { mock: 'labMock:ready' }, not_set_up: { mock: 'labMock:not_set_up', keeps: 'ready' }, no_apify: { mock: 'labMock:no_apify', keeps: 'ready' } },
    regions: r.regions,
    order: r.order,
    children_order: {},
    gaps: r.gaps ?? {},
    scroll: { page: true, inner: r.inner ?? [] },
    tolerance: { w_pts: 2.5, h_pct: 6, gap_px: 8, align_px: 12, fixed_px: 8, keep_h_pct: 50 },
    overrides: [],
    at390: null,
    note: r.note,
  };
}

/**
 * W10-27's FounderOS side of the screenshot pairs (FOS_PARITY_CAPTURE, set by
 * scripts/fos/parity/capture-founderos.mjs): each redesigned page's first
 * screen, and on Today each parity widget's card on its own.
 */
async function captureLab(page: Page, screen: string, dir: string) {
  const { mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(dir, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  // Let the network turn to a settled frame (the layout project runs with reduced motion: one still frame).
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(dir, `${screen}.founderos.png`), fullPage: screen === 'lab-today' });
  if (screen === 'lab-today') {
    await page.locator('[data-layout="lab-top.network"]').screenshot({ path: join(dir, 'lab-network.founderos.png') });
    await page.locator('[data-layout="lab-top.breakouts"]').screenshot({ path: join(dir, 'lab-breakouts-widget.founderos.png') });
  }
}

/** Run a W10 record's states the way the generated parity specs do, enforced. */
export function labLayout(json: Record<string, unknown>) {
  const record: LayoutRecord = parseRecord(json, String(json.screen));
  test.describe(`layout: ${record.screen}`, () => {
    for (const state of stateNames(record)) {
      test(`${record.screen} › ${state}`, async ({ page }) => {
        const def = stateDef(record, state);
        let ready: Measurement | undefined;
        if (def.keeps) {
          const other: Page = await page.context().newPage();
          await openState(other, record, def.keeps);
          ready = await measureLayout(other, record);
          await other.close();
        }
        const opened = await openState(page, record, state);
        const run = await layoutReport(page, record, state, { ready, write: 'failure' });
        if (process.env.FOS_PARITY_CAPTURE && state === 'ready') await captureLab(page, record.screen, process.env.FOS_PARITY_CAPTURE);
        const problems: string[] = [];
        if (!opened.resolved.found) problems.push(`state mock: ${opened.resolved.note}`);
        if (opened.api.unmocked.length) problems.push(`API calls without a mock: ${opened.api.unmocked.join(', ')}`);
        if (!run.ok) problems.push(describeFailures(run));
        if (problems.length) throw new Error(`${problems.join('\n')}${run.reportFile ? ` report: ${run.reportFile}` : ''}`);
      });
    }
  });
}

