/**
 * The harness on a Playwright page: wait, measure, check, report.
 *
 *   const report = await expectLayout(page, loadRecord('funnel'), 'not_set_up', { ready });
 *
 * `expectLayout` throws with every failure listed when the record is enforced
 * (or `enforce: true`); `layoutReport` never throws on a failed check.
 */
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';
import { checkLayout, describeFailures, type LayoutReport } from './checks.ts';
import { founderosTargets, measureInPage, type Measurement } from './measure.ts';
import { regionsIn, type LayoutRecord } from './record.ts';
import { reportFileName, writeReport } from './report.ts';

export type LayoutOptions = {
  at?: 1440 | 390;
  /** The measurement of the state this one keeps (W16 §3.3). */
  ready?: Measurement;
  /** Where reports go. Default: `<project output>/layout`, else `test-results/layout`. */
  reportDir?: string;
  /** Write the HTML report on failure (default), always, or never. */
  write?: 'failure' | 'always' | 'never';
  /** Throw on failures even when the record is pending. */
  enforce?: boolean;
  /** How long to wait for `[data-state="loading"]` to clear inside the regions. */
  timeout?: number;
};

export type LayoutRun = LayoutReport & { reportFile?: string };

/** Fonts loaded, then no region still loading (W16 §3.9). */
export async function waitForLayout(page: Page, ids: string[], timeout = 10_000): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page
    .waitForFunction(
      (sel) => !Array.from(document.querySelectorAll(sel)).some((el) => el.matches('[data-state="loading"]') || el.querySelector('[data-state="loading"]')),
      ids.map((id) => `[data-layout="${id}"]`).join(',') || ':not(*)',
      { timeout },
    )
    .catch(() => undefined);
}

/** Measure every region the record names, on the page as it is now. */
export async function measureLayout(page: Page, record: LayoutRecord, opts: { timeout?: number } = {}): Promise<Measurement> {
  const ids = record.regions.map((g) => g.id);
  await waitForLayout(page, ids, opts.timeout);
  return page.evaluate(measureInPage, { regions: founderosTargets(ids) });
}

export function pngSize(png: Buffer): { w: number; h: number } {
  return { w: png.readUInt32BE(16), h: png.readUInt32BE(20) };
}

function defaultReportDir(): string {
  try {
    return join(test.info().project.outputDir, 'layout');
  } catch {
    return join(process.cwd(), 'test-results', 'layout');
  }
}

/** Measure and check a state; write the report; never throws on a failed check. */
export async function layoutReport(page: Page, record: LayoutRecord, state: string, opts: LayoutOptions = {}): Promise<LayoutRun> {
  const at = opts.at ?? 1440;
  const m = await measureLayout(page, record, { timeout: opts.timeout });
  const report: LayoutRun = checkLayout(record, m, { state, at, ready: opts.ready });
  const write = opts.write ?? 'failure';
  if (write === 'always' || (write === 'failure' && !report.ok)) {
    const png = await page.screenshot({ fullPage: true, animations: 'disabled' }).catch(() => null);
    const file = join(opts.reportDir ?? defaultReportDir(), reportFileName(report));
    report.reportFile = writeReport(file, report, png ? { png, ...pngSize(png) } : null);
    try {
      await test.info().attach(reportFileName(report), { path: file, contentType: 'text/html' });
    } catch {
      /* outside a test */
    }
  }
  return report;
}

/** As layoutReport, then throw with every failure when the record is enforced. */
export async function expectLayout(page: Page, record: LayoutRecord, state = Object.keys(record.states)[0]!, opts: LayoutOptions = {}): Promise<LayoutRun> {
  const report = await layoutReport(page, record, state, opts);
  if ((opts.enforce || record.status === 'enforced') && !report.ok) {
    throw new Error(`${describeFailures(report)}${report.reportFile ? `\n  report: ${report.reportFile}` : ''}`);
  }
  return report;
}

/** The region ids a state shows, for waits. */
export function stateRegionIds(record: LayoutRecord, state: string, at: 1440 | 390 = 1440): string[] {
  const ids = regionsIn(record, state).map((g) => g.id);
  return at === 390 && record.at390 ? record.at390.order.filter((id) => ids.includes(id)) : ids;
}
