/**
 * The body of every generated `<screen>.spec.ts` (W16 §3.5, §3.9): one test per
 * record state at 1440 × 900, one per `at390` state at 390 × 844.
 *
 * - **Enforced** records fail on any check, a missing state mock or an API call
 *   the mock does not answer.
 * - **Pending** records run, write their report and are marked skipped with a
 *   `layout-pending` annotation: they report, and they don't fail the gate.
 *   A pending record whose checks all pass says so (flip it to enforced).
 * - `FOS_PARITY_CAPTURE=<dir>` also saves `<name>.founderos.png` for the pairs
 *   (scripts/fos/parity/capture-founderos.mjs sets it).
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';
import { E2E_WORKSPACE_ID, mockApi, type MockApi } from '../../mock-api';
import { describeFailures } from './checks.ts';
import { layoutReport, measureLayout, stateRegionIds, type LayoutRun } from './expect-layout.ts';
import type { Measurement } from './measure.ts';
import { loadRecord, pairName, stateDef, stateNames, type LayoutRecord } from './record.ts';
import { resolveState, type ResolvedState } from './states.ts';

type Opened = { api: MockApi; resolved: ResolvedState };

/** Open a record state the way the `layout` project measures it: mocks, shell state, route, waits. */
export async function openState(page: Page, record: LayoutRecord, state: string, at: 1440 | 390 = 1440): Promise<Opened> {
  const def = stateDef(record, state);
  const resolved = await resolveState(def.mock);
  if (at === 390) await page.setViewportSize({ width: 390, height: 844 });
  const api = await mockApi(page, { welcomeChecked: true, ...(resolved.api ?? {}) });
  // A workspace is selected and the sidebar is expanded (W16 §3.9).
  await page.addInitScript((id) => {
    localStorage.setItem('fos-workspace-id', id);
    localStorage.setItem('fos-sidebar', '1');
  }, E2E_WORKSPACE_ID);
  await page.goto(resolved.path ?? def.path ?? record.route);
  await page.locator('main').first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined);
  // The chat dock is closed.
  const dock = page.locator('[data-testid="chat-dock-toggle"][aria-pressed="true"]');
  if (await dock.count()) await dock.first().click();
  if (resolved.setup) await resolved.setup(page);
  const ids = stateRegionIds(record, state, at);
  if (ids.length) {
    await page
      .locator(ids.map((id) => `[data-layout="${id}"]`).join(','))
      .first()
      .waitFor({ state: 'attached', timeout: record.status === 'enforced' ? 15_000 : 4_000 })
      .catch(() => undefined);
  }
  return { api, resolved };
}

async function saveCapture(page: Page, record: LayoutRecord, state: string, at: 1440 | 390) {
  const dir = process.env.FOS_PARITY_CAPTURE;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(dir, `${pairName(record, state, at)}.founderos.png`), animations: 'disabled' });
}

function settle(run: LayoutRun, record: LayoutRecord, opened: Opened) {
  const where = run.reportFile ? ` report: ${run.reportFile}` : '';
  const label = `${record.screen} › ${run.state}${run.at === 390 ? ' @390' : ''}`;
  if (record.status === 'enforced') {
    const problems: string[] = [];
    if (!opened.resolved.found) problems.push(`state mock: ${opened.resolved.note}`);
    if (opened.api.unmocked.length) problems.push(`API calls without a mock: ${opened.api.unmocked.join(', ')}`);
    if (!run.ok) problems.push(describeFailures(run));
    if (problems.length) throw new Error(`${problems.join('\n')}${where}`);
    return;
  }
  const summary = run.ok
    ? `${label}: pending record passes all ${run.results.length} checks; ${record.owner} can flip it to enforced`
    : `${label}: pending (${record.owner}, ${record.phase}): ${run.failures.length} of ${run.results.length} checks fail; ${opened.resolved.note}.${where}`;
  test.info().annotations.push({ type: 'layout-pending', description: summary });
  console.log(`[layout] ${summary}`);
  test.skip(!run.ok, summary);
}

/** Define the layout tests for one parity screen. */
export function layoutSpec(screen: string): void {
  const record = loadRecord(screen);
  test.describe(`layout: ${screen}`, () => {
    for (const state of stateNames(record)) {
      test(`${screen} › ${state}`, async ({ page }) => {
        const def = stateDef(record, state);
        let ready: Measurement | undefined;
        if (def.keeps) {
          const other = await page.context().newPage();
          await openState(other, record, def.keeps);
          ready = await measureLayout(other, record);
          await other.close();
        }
        const opened = await openState(page, record, state);
        const run = await layoutReport(page, record, state, { ready, write: record.status === 'enforced' ? 'failure' : 'always' });
        await saveCapture(page, record, state, 1440);
        settle(run, record, opened);
      });
    }
    for (const state of record.at390?.states ?? []) {
      test(`${screen} › ${state} @390`, async ({ page }) => {
        const opened = await openState(page, record, state, 390);
        const run = await layoutReport(page, record, state, { at: 390, write: record.status === 'enforced' ? 'failure' : 'always' });
        await saveCapture(page, record, state, 390);
        settle(run, record, opened);
      });
    }
  });
}
