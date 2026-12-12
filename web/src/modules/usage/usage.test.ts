import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { breakdownQuery, summaryQuery, usageKeys } from './api';
import { fmtCents, fmtMoney, notReported, stepPeriod, dollars } from './format';
import { periodOf } from './hooks';
import { parseTrail, keyParam, keyValue } from './spend';
import { SAMPLE } from './sample';

/** M11-U01: the money formatter, periods, the drill trail and the query keys. */
describe('money formatter', () => {
  it('null is Not reported, never 0', () => {
    expect(fmtCents(null)).toBe('Not reported');
    expect(fmtMoney(null)).toBe('Not reported');
    expect(fmtMoney({ cents: null, unknown_count: 3 })).toBe('Not reported');
    expect(dollars(null)).toBeNull();
  });
  it('a partly known figure says how many events did not report', () => {
    expect(fmtMoney({ cents: 4820, unknown_count: 3 })).toBe('$48.20 + 3 not reported');
    expect(notReported({ unknown_count: 3 })).toBe('+ 3 not reported');
    expect(notReported({ unknown_count: 0 })).toBe('');
  });
  it('a known figure is dollars and cents; nothing at all is Nothing recorded', () => {
    expect(fmtMoney({ cents: 123456, unknown_count: 0 })).toBe('$1,234.56');
    expect(fmtMoney({ cents: 0, unknown_count: 0 })).toBe('$0.00');
    expect(fmtMoney({ cents: null, unknown_count: 0 })).toBe('Nothing recorded');
  });
});

describe('periods', () => {
  it('steps a day, a week and a month', () => {
    expect(stepPeriod('day', '2026-11-30', 1)).toBe('2026-12-01');
    expect(stepPeriod('week', '2026-11-22', -1)).toBe('2026-11-15');
    expect(stepPeriod('month', '2026-01-31', 1)).toBe('2026-02-01');
    expect(stepPeriod('month', '2026-01-15', -1)).toBe('2025-12-01');
  });
  it('search params become the query period', () => {
    expect(periodOf({ period: 'week', at: '2026-11-11', sample: 1 })).toEqual({ period: 'week', at: '2026-11-11' });
    expect(periodOf({})).toEqual({});
  });
});

describe('drilldown', () => {
  it('an absent key travels as ~ and filters as empty', () => {
    expect(keyParam(null)).toBe('~');
    expect(keyValue('~')).toBe('');
    expect(keyValue('a1')).toBe('a1');
  });
  it('reads the trail of parent drills', () => {
    expect(parseTrail('agent:a1,kind:llm')).toEqual([
      { by: 'agent', key: 'a1' },
      { by: 'kind', key: 'llm' },
    ]);
    expect(parseTrail('galaxy:x')).toEqual([]);
    expect(parseTrail(undefined)).toEqual([]);
  });
});

describe('query keys', () => {
  it('start with usage, so the usage topic refreshes every one', () => {
    expect(summaryQuery({}).queryKey[0]).toBe('usage');
    expect(breakdownQuery({}, 'agent', { kind: 'llm' }).queryKey).toEqual(['usage', 'breakdown', {}, 'agent', { kind: 'llm' }]);
    expect(usageKeys.credits[0]).toBe('usage');
    const qc = new QueryClient();
    expect(qc.getQueryCache().findAll({ queryKey: usageKeys.all })).toEqual([]);
  });
  it('sample data keeps unknown values null', () => {
    const s = SAMPLE.series('month');
    expect(s.buckets.some((b) => b.values.llm === null)).toBe(true);
    expect(SAMPLE.llm('month').unpriced_models).toContain('local-model');
  });
});
