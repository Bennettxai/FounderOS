import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runPollInterval, TERMINAL } from './run-progress';
import { labSearchSchema, openSheet, pageFilters, SHEET_ORDER, withoutSheets } from './search';
import { hrefTarget } from './nav';

describe('run progress cadence (M03 §3.3)', () => {
  it('polls every 4 s, then 8 s after 2 minutes, then 15 s after 10 minutes', () => {
    expect(runPollInterval(0)).toBe(4_000);
    expect(runPollInterval(119_999)).toBe(4_000);
    expect(runPollInterval(120_000)).toBe(8_000);
    expect(runPollInterval(599_999)).toBe(8_000);
    expect(runPollInterval(600_000)).toBe(15_000);
    expect(runPollInterval(3_600_000)).toBe(15_000);
  });

  it('stops at every finish state', () => {
    for (const s of ['done', 'failed', 'stopped', 'refused']) expect(TERMINAL.has(s)).toBe(true);
    for (const s of ['queued', 'running', 'reading']) expect(TERMINAL.has(s)).toBe(false);
  });
});

describe('sheets from the URL (M03 §3.1)', () => {
  const parse = (q: Record<string, unknown>) => labSearchSchema.parse(q);

  it('opens one sheet, by precedence script, test, event, idea, post, ask, setup', () => {
    expect(SHEET_ORDER).toEqual(['script', 'test', 'event', 'idea', 'post', 'ask', 'setup']);
    const all = parse({ post: 'p', event: 'e', idea: 'i', script: 's', test: 't', ask: 'q', setup: 'keys' });
    expect(openSheet(all, '/lab')).toEqual({ kind: 'script', arg: 's' });
    expect(openSheet(parse({ post: 'p', event: 'e' }), '/lab')).toEqual({ kind: 'event', arg: 'e' });
    expect(openSheet(parse({ post: 'p', ask: 'q' }), '/lab/radar')).toEqual({ kind: 'post', arg: 'p' });
    expect(openSheet(parse({ setup: 'spend' }), '/lab')).toEqual({ kind: 'setup', arg: 'spend' });
    expect(openSheet(parse({}), '/lab')).toBeNull();
  });

  it('on /lab/ideas, ?idea= selects the pane and is not a sheet', () => {
    expect(openSheet(parse({ idea: 'i' }), '/lab/ideas')).toBeNull();
    expect(openSheet(parse({ idea: 'i', post: 'p' }), '/lab/ideas/')).toEqual({ kind: 'post', arg: 'p' });
    expect(openSheet(parse({ idea: 'i' }), '/lab/breakouts')).toEqual({ kind: 'idea', arg: 'i' });
  });

  it('closing drops every sheet param and keeps the page filters', () => {
    const s = parse({ post: 'p', st: 'x', ver: '2', platform: 'tiktok', days: '30' });
    expect(withoutSheets(s)).toEqual({ platform: 'tiktok', days: 30 });
  });

  it('drops bad values instead of failing the route', () => {
    expect(parse({ setup: 'nope', days: '14', sample: '2', ver: '0' })).toEqual({});
    expect(parse({ sample: '1', dual_high: '1' })).toEqual({ sample: 1, dual_high: 1 });
  });

  it('sends page filters as strings, with the sample flag', () => {
    const s = parse({ platform: 'x', days: '7', sample: '1', post: 'p' });
    expect(pageFilters(s, ['platform', 'days', 'format'])).toEqual({ platform: 'x', days: '7', sample: '1' });
  });
});

describe('numbers are rendered from their text (M03 §3.0 honesty, W10-23)', () => {
  // A Num carries {value, n, text}; the server writes the text, including
  // "not enough yet" under n=5. The UI must never format `.value` itself.
  // W10-23 extends it to the widgets (widgets/*.ts and *.tsx) and every .ts here.
  const dir = __dirname;
  const files = [
    ...readdirSync(dir).filter((f) => (f.endsWith('.tsx') || f.endsWith('.ts')) && !f.endsWith('.test.ts')),
    ...readdirSync(join(dir, 'widgets'))
      .filter((f) => (f.endsWith('.tsx') || f.endsWith('.ts')) && !f.endsWith('.test.ts'))
      .map((f) => join('widgets', f)),
  ];
  const formatter = /(toFixed|toLocaleString|toPrecision|Intl\.NumberFormat|formatNumber|formatPct|formatCurrency)\s*\(/;

  it.each(files)('%s never formats a number itself', (f) => {
    const src = readFileSync(join(dir, f), 'utf8');
    expect(formatter.test(src), `${f} formats a number on the client`).toBe(false);
    // `.value` may be compared with null (to pick the missing state) or handed to a
    // chart, but never printed: not as a JSX child, not in a template, not via String().
    const printed = src.match(/>\s*\{[^{}]*\.value\s*\}|\$\{[^{}]*\.value\s*\}|String\([^()]*\.value\)/g) ?? [];
    expect(printed, `${f} prints a raw .value`).toEqual([]);
  });
});

describe('view-model hrefs (W10-04, W10-06, W10-16)', () => {
  it('a query patches this route, a path is another Lab route with its own search, a hash is an anchor', () => {
    expect(hrefTarget('?post=p1')).toEqual({ kind: 'patch', patch: { post: 'p1' } });
    expect(hrefTarget('?setup=sources')).toEqual({ kind: 'patch', patch: { setup: 'sources' } });
    expect(hrefTarget('/lab/breakouts?creator=c1&days=30')).toEqual({ kind: 'route', to: '/lab/breakouts', search: { creator: 'c1', days: 30 } });
    expect(hrefTarget('#lab-brief')).toEqual({ kind: 'anchor', href: '#lab-brief' });
  });
});
