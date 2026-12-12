// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BudgetsFile, budgetsJsonSchema } from './budgets';

/**
 * C-08: budgets.json is valid against budgets.schema.json (which is the zod
 * schema, kept current), was measured (machine, Chrome, date, load), and
 * holds the rules of C §3.7 and §3.8.
 */
const read = (name: string) => JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')) as unknown;

describe('canvas LOD budgets', () => {
  it('budgets.schema.json is the zod schema, current', () => {
    expect(read('budgets.schema.json')).toEqual(JSON.parse(JSON.stringify(budgetsJsonSchema())));
  });

  it('budgets.json validates against it', () => {
    const r = BudgetsFile.safeParse(read('budgets.json'));
    expect(r.success, r.success ? '' : JSON.stringify(r.error.issues, null, 2)).toBe(true);
  });

  it('holds the sweep rules: mounted iframes at least the hot ones, terminals at most the context cap minus 4, one native view', () => {
    const f = BudgetsFile.parse(read('budgets.json'));
    expect(f.budgets.iframe_mounted).toBeGreaterThanOrEqual(f.budgets.iframe);
    expect(f.budgets.webgl).toBeLessThanOrEqual(f.measured.webgl_context_cap - 4);
    expect(f.budgets.native).toBe(1);
    expect(f.measured.load.samples.length).toBeGreaterThan(0);
    expect(f.measured.load.max).toBe(Math.max(...f.measured.load.samples));
    // Not report-only means every run stayed under CR27's limit.
    if (!f.measured.report_only) expect(f.measured.load.max).toBeLessThan(8);
  });

  it('each budget is the largest passing sweep value minus one step (C §3.8), or lower after the combined check', () => {
    const f = BudgetsFile.parse(read('budgets.json'));
    const pairs = [
      ['iframe', f.budgets.iframe],
      ['webgl', f.budgets.webgl],
      ['video', f.budgets.video],
      ['stream', f.budgets.stream],
    ] as const;
    for (const [k, v] of pairs) {
      const s = f.measured.sweep[k];
      expect(s.largest_passing, k).not.toBeNull();
      expect(v, k).toBeLessThanOrEqual(s.largest_passing! - s.step);
    }
    expect(f.measured.scenario_a.at_budgets.pass).toBe(true);
  });
});
