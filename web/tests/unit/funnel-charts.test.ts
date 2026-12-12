import { describe, expect, it } from 'vitest';
import { funnelConversions } from '@/components/ui/funnel-step';
import { cashSteps, pctOneDecimal, stageSteps } from '@/modules/funnel/model';

/** M04 W6 parts (X33): the server's numbers go into funnel-step as they came, and an unknown rate is never a number. */
describe('stage funnel', () => {
  it('keeps the server conversion, a dash when it gave none, and one decimal', () => {
    const stages = stageSteps({
      stages: [
        { stage: 'first_touch', label: 'First touch', count: 25, conv_from_prev: null },
        { stage: 'engaged', label: 'Engaged', count: 0, conv_from_prev: 0 },
        { stage: 'nurtured', label: 'Nurtured', count: 0, conv_from_prev: null },
      ],
    });
    expect(funnelConversions(stages)).toEqual([null, 0, null]);
    expect(stages[2]!.conversion).toBeNull();
    expect(pctOneDecimal(0.818)).toBe('81.8 %');
  });
});

describe('content to cash', () => {
  const step = (metric: string, value: number, rate: { value: number | null; low_sample?: boolean; money?: boolean } | null) => ({
    metric,
    label: metric,
    value,
    rate_from_prev: rate ? { label: metric, value: rate.value, low_sample: rate.low_sample ?? false, money: rate.money ?? false } : null,
  });
  it('a low sample reads "low sample", revenue is money with no bar, a missing rate is a dash', () => {
    const out = cashSteps({
      currency: 'USD',
      steps: [step('clicks', 100, null), step('visits', 70, { value: 0.7 }), step('forms', 3, { value: 0.04, low_sample: true }), step('bookings', 1, { value: null }), step('revenue', 4200, { value: 0.5 })],
    });
    expect(out[2]).toMatchObject({ conversion: null, conversionNote: 'low sample' });
    expect(out[3]).toMatchObject({ conversion: null });
    expect(out[3]!.conversionNote).toBeUndefined();
    expect(out[4]).toMatchObject({ noBar: true, conversion: 0.5 });
    expect(out[4]!.display).toMatch(/4,200/);
    expect(funnelConversions(out)).toEqual([null, 0.7, null, null, 0.5]);
  });
});
