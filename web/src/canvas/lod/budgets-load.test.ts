// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMPILED_BUDGETS, _resetWarned, loadBudgets, resolveBudgets } from './load';

/**
 * C-32 (C §3.7): the budgets are compiled in from budgets.json, and the
 * test-only `FOS_CANVAS_BUDGETS` override reaches the client through
 * `GET /canvas/config` as `budgets`. A valid override wins; a missing one
 * keeps the compiled budgets; an invalid one is ignored and logged once.
 */
const file = JSON.parse(readFileSync(new URL('./budgets.json', import.meta.url), 'utf8')) as { budgets: unknown };
const override = { iframe: 1, iframe_mounted: 2, webgl: 3, video: 1, stream: 1, native: 1 };

afterEach(() => _resetWarned());

describe('budgets: compiled in, and the override', () => {
  it('the compiled budgets are budgets.json', () => {
    expect(COMPILED_BUDGETS).toEqual(file.budgets);
  });

  it('a valid override from /canvas/config wins', () => {
    expect(resolveBudgets(override)).toEqual(override);
  });

  it('no override keeps the compiled budgets', () => {
    expect(resolveBudgets(undefined)).toBe(COMPILED_BUDGETS);
    expect(resolveBudgets(null)).toBe(COMPILED_BUDGETS);
  });

  it('an invalid override is ignored and logged once', () => {
    const log = vi.fn();
    const bad = [{ ...override, webgl: -1 }, { ...override, native: 2 }, { ...override, extra: 1 }, { iframe: 'six' }, 'nope', 42];
    for (const b of bad) expect(resolveBudgets(b, log), JSON.stringify(b)).toBe(COMPILED_BUDGETS);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/FOS_CANVAS_BUDGETS override is invalid/);
  });

  it('loadBudgets reads /canvas/config, and falls back to the compiled budgets when it fails', async () => {
    expect(await loadBudgets(async () => ({ budgets: override }))).toEqual(override);
    expect(await loadBudgets(async () => ({}))).toBe(COMPILED_BUDGETS);
    expect(await loadBudgets(async () => null)).toBe(COMPILED_BUDGETS);
    expect(
      await loadBudgets(async () => {
        throw new Error('offline');
      }),
    ).toBe(COMPILED_BUDGETS);
  });
});
