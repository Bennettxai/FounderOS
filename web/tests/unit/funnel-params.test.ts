import { describe, expect, it } from 'vitest';
import { activeFunnelTab, compactSearch, funnelParams, funnelSearchSchema, leadKind, rateText, validLiveURL, money, FUNNEL_TABS } from '@/modules/funnel/model';

// M04 §9: useFunnelParams' typed params and their defaults (period 90d,
// compare previous), read through the route's own search schema.
describe('useFunnelParams model', () => {
  const parse = (raw: Record<string, unknown>) => funnelSearchSchema.parse(raw);

  it('defaults: period 90d, compare previous, grain weekly, lane all, first touch, not sample', () => {
    const p = funnelParams(parse({}), 'overview');
    expect(p).toMatchObject({ period: '90d', compare: 'previous', grain: 'weekly', lane: 'all', touch: 'first', sample: false, q: '' });
  });

  it('Attribution takes 7d, 30d or 90d and defaults to 30d', () => {
    expect(funnelParams(parse({}), 'attribution').period).toBe('30d');
    expect(funnelParams(parse({ period: '7d' }), 'attribution').period).toBe('7d');
    expect(funnelParams(parse({ period: '365d' }), 'attribution').period).toBe('30d');
    expect(funnelParams(parse({ period: '7d' }), 'overview').period).toBe('90d');
  });

  it('unknown values fall back to the default instead of failing the route', () => {
    const p = funnelParams(parse({ period: 'forever', compare: 'nope', lane: 'tv', stage: 'won', focus: 'push', sample: '1', touch: 'last' }), 'overview');
    expect(p).toMatchObject({ period: '90d', compare: 'previous', lane: 'all', stage: undefined, focus: 'push', sample: true, touch: 'last' });
  });

  it('keeps the typed filters and the sheet params', () => {
    const p = funnelParams(parse({ stage: 'opted_in', state: 'stalled', source: 'gohighlevel', q: 'dana', lead: 'attio:rec_1', magnet: 'new', status: 'live', content: 'ci_1' }), 'journeys');
    expect(p).toMatchObject({ stage: 'opted_in', state: 'stalled', source: 'gohighlevel', q: 'dana', lead: 'attio:rec_1', magnet: 'new', status: 'live', content: 'ci_1' });
    expect(leadKind('trakyo:ld_1')).toEqual({ kind: 'trakyo', id: 'ld_1' });
    expect(leadKind('attio:rec_1')).toEqual({ kind: 'journey', id: 'attio:rec_1' });
  });

  it('compactSearch drops empty values so URLs stay short', () => {
    expect(compactSearch({ period: '30d', q: '', lead: undefined })).toEqual({ period: '30d' });
  });

  it('maps every tab route to its tab', () => {
    for (const t of FUNNEL_TABS) expect(activeFunnelTab(t.href)).toBe(t.id);
    expect(activeFunnelTab('/funnel/journeys/')).toBe('journeys');
  });

  it('a low-sample rate reads "low sample", never a number; money keeps its currency', () => {
    expect(rateText({ value: null, low_sample: true })).toBe('low sample');
    expect(rateText({ value: null, low_sample: false })).toBe('Rate not given');
    expect(rateText({ value: 0.42, low_sample: false })).toBe('42%');
    expect(money(31000, 'EUR')).toBe('€31,000');
    expect(money(null)).toBe('Not reported');
  });

  it('the register URL rule matches the API: https, a host, no username or password', () => {
    for (const ok of ['', 'https://brody.example/kit', 'HTTPS://brody.example', 'https://brody.example/a?x=a@b']) expect(validLiveURL(ok), ok).toBe(true);
    for (const bad of ['http://brody.example', 'https://user:pw@brody.example', 'https://@brody.example', 'https:///kit', 'brody.example/kit']) expect(validLiveURL(bad), bad).toBe(false);
  });
});
