import { describe, expect, it } from 'vitest';
import type { HomePayload } from './api';
import { setupHrefFor } from '@/modules/connections/public';
import { dollars, ORDER, rate, SCREEN_CAP, screenSummary, statusLine, tierFor } from './model';

/** M01-U10: the dock's screen context (§3.5) and the header rules shared with Go. */

const meta = { source: 's', as_of: '2026-11-23T10:00:00Z' };

function payload(sections: HomePayload['sections']): HomePayload {
  return {
    as_of: '2026-11-23T10:00:00Z',
    sample: false,
    workspace: {
      name: 'Northwind',
      timezone: 'UTC',
      timezone_source: 'utc',
      local_date: '2026-11-23',
    },
    greeting: { name: 'Ada', part_of_day: 'morning' },
    status_line: [],
    status_pills: [],
    sections,
  };
}

const needs = (titles: string[], total = titles.length): HomePayload['sections']['needs_you'] => ({
  ...meta,
  state: 'ready',
  data: {
    total,
    view_all: [],
    rows: titles.map((t, i) => ({
      kind: 'approval',
      id: `a${i}`,
      title: t,
      detail: '',
      priority: 'normal',
      waiting_since: meta.as_of,
      age: '1 h',
      owner: { kind: 'agent', id: 'x', name: 'Editor' },
      estimate_cents: null,
      actions: [],
      href: null,
    })),
  },
});

describe('screenSummary', () => {
  it('builds the summary from ready sections only', () => {
    const p = payload({
      needs_you: needs(['Approve render v2', 'Send the update'], 3),
      done_today: {
        ...meta,
        state: 'ready',
        data: {
          count: 4,
          tasks: 2,
          runs: 1,
          renders: 1,
          failed: 0,
          since: meta.as_of,
          caption: '',
          rows: [],
        },
      },
      spend: {
        ...meta,
        state: 'ready',
        data: {
          period_start: '',
          period_end: '',
          tz: 'UTC',
          known_cents: 4120,
          unpriced_events: 0,
          by_kind: [],
          budget: {
            cap_cents: 20000,
            alert_pct: 80,
            hard_stop: true,
            used_pct: 20.6,
            state: 'under',
          },
          credits: null,
          credits_state: 'not_configured',
          billing: null,
          billing_state: null,
        },
      },
      computers: {
        ...meta,
        state: 'ready',
        data: {
          rows: [],
          per_hour_cents: 110,
          without_rate: 0,
          cloud_usable: true,
          own_mac_registered: false,
        },
      },
      team: {
        ...meta,
        state: 'error',
        error: { code: 'x', message: 'down', ref: 'r' },
      },
      outputs: { ...meta, state: 'timeout' },
    });
    const s = screenSummary(p);
    expect(s).toBe('Needs you: 3 (Approve render v2, Send the update, ...). Done today: 4. Spend this month: $41.20 of $200.00. Computers running: 0 at $1.10 an hour.');
    expect(s).not.toMatch(/Team|outputs/);
  });

  it('never says a number its source did not give', () => {
    const p = payload({
      spend: {
        ...meta,
        state: 'ready',
        data: {
          period_start: '',
          period_end: '',
          tz: 'UTC',
          known_cents: null,
          unpriced_events: 3,
          by_kind: [],
          budget: null,
          credits: null,
          credits_state: 'ready',
          billing: null,
          billing_state: null,
        },
      },
    });
    expect(screenSummary(p)).toBe('Spend this month: not reported (3 events have no price yet).');
  });

  it('is at most 4,000 characters', () => {
    const many = Array.from({ length: 5 }, (_, i) => `${'A very long approval title '.repeat(40)}${i}`);
    const s = screenSummary(payload({ needs_you: needs(many, 900) }));
    expect(s.length).toBeLessThanOrEqual(SCREEN_CAP);
    expect(s.endsWith('...')).toBe(true);
  });

  // W04-30: the business sections join the summary, from ready sections only.
  it('summarises the business sections and leaves unready ones out', () => {
    const p = payload({
      revenue: {
        ...meta,
        state: 'ready',
        data: {
          ytd_cents: 63100000,
          currency: 'USD',
          from: '2026-01-01',
          by_source: [
            { source: 'organic', label: 'Organic', cents: 34710000 },
            { source: 'ads', label: 'Ads', cents: null },
            { source: 'crm_inbound', label: 'CRM inbound', cents: 28390000 },
          ],
          delta_pct: null,
          trakyo_cents: null,
          trakyo_window: null,
        },
      },
      inbound: {
        ...meta,
        state: 'ready',
        data: {
          last_24h: null,
          today: 22,
          resolution: 'day',
          hourly: Array(24).fill(null),
          daily: [],
          channels: [],
        },
      },
      kpis: {
        ...meta,
        state: 'ready',
        data: {
          connections_live: 11,
          connections_total: 17,
          agents_live: 5,
          agents_total: 7,
          runs_7d: 214,
          brain_pages: null,
        },
      },
      agents_live: {
        ...meta,
        state: 'ready',
        data: {
          live: 2,
          total: 3,
          more: 0,
          rows: [
            {
              agent_id: 'a',
              name: 'Drake',
              avatar: {
                character: 'orbit',
                palette: 'cat-1',
                accessory: null,
                chosen: false,
                catalog_version: 1,
              },
              state: 'idle',
              href: '/agents',
            },
          ],
        },
      },
      brain: {
        ...meta,
        state: 'not_configured',
        setup: { slug: 'optimalengine', href: setupHrefFor('optimalengine') },
      },
      audience: {
        ...meta,
        state: 'error',
        error: { code: 'x', message: 'down', ref: 'r' },
      },
    });
    const s = screenSummary(p);
    expect(s).toContain('Revenue this year: $631,000.00 (Organic $347,100.00, CRM inbound $283,900.00).');
    expect(s).toContain('Inbound today: 22.');
    expect(s).toContain('11 of 17 connections live, 214 runs in 7 days.');
    expect(s).toContain('Agents live: 2 of 3 (Drake).');
    expect(s).not.toMatch(/Brain|Audience|brain pages/);
  });

  it('marks sample data', () => {
    expect(screenSummary({ ...payload({}), sample: true })).toBe('Sample data, not this workspace.');
  });
});

describe('statusLine (mirrors Go)', () => {
  it('drops clauses whose section is not ready', () => {
    const p = payload({
      needs_you: needs(['a', 'b', 'c']),
      computers: {
        ...meta,
        state: 'ready',
        data: {
          rows: [
            {
              id: 'm',
              name: 'M',
              kind: 'own_machine',
              size: null,
              state: 'running',
              cost_per_hour_cents: null,
              running_since: meta.as_of,
              assigned_to: null,
              href: null,
            },
          ],
          per_hour_cents: null,
          without_rate: 1,
          cloud_usable: true,
          own_mac_registered: true,
        },
      },
      spend: { ...meta, state: 'error' },
    });
    expect(statusLine(p.sections)).toEqual(['3 need you', '1 computer running']);
  });
});

describe('formats and tiers', () => {
  it('formats money and rates', () => {
    expect(dollars(4120)).toBe('$41.20');
    expect(dollars(123456789)).toBe('$1,234,567.89');
    expect(rate(null)).toBe('Rate not given');
    expect(rate(110)).toBe('$1.10 an hour');
  });

  it('picks the §3.1 tiers by container width', () => {
    expect(tierFor(1080)).toBe('wide');
    expect(tierFor(1079)).toBe('medium');
    expect(tierFor(640)).toBe('medium');
    expect(tierFor(639)).toBe('narrow');
    expect(ORDER.wide).toEqual(['left', 'main', 'right']);
    expect(ORDER.narrow).toEqual(['main', 'left', 'right']);
  });
});
