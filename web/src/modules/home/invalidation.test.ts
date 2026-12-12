import { describe, expect, it, vi } from 'vitest';
import { FOS_TOPICS } from '@/api/events';
import { setupHrefFor } from '@/modules/connections/public';
import type { HomePayload } from './api';
import { createDebouncer, DEBOUNCE_MS, sectionsFor, sectionsWithSetup, TOPIC_SECTIONS } from './invalidation';

/** M01-A02: the §5.4 topic map and the 500 ms debounce. */

const meta = { source: 's', as_of: '2026-11-23T10:00:00Z' };

function payload(over: Partial<HomePayload['sections']> = {}): HomePayload {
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
    sections: {
      needs_you: {
        ...meta,
        state: 'empty',
        data: { total: 0, rows: [], view_all: [] },
      },
      team: {
        ...meta,
        state: 'ready',
        data: {
          departments: 1,
          agents: 1,
          people: 0,
          running: 0,
          graph_href: '/agents',
        },
      },
      ...over,
    },
  };
}

describe('the topic map (§5.4)', () => {
  it('maps every fixed topic to its sections', () => {
    expect(sectionsFor('approvals', undefined)).toEqual(['needs_you']);
    expect(sectionsFor('agents', undefined)).toEqual(['needs_you', 'done_today', 'team', 'quick_actions', 'agents', 'agents_live', 'kpis']);
    expect(sectionsFor('threads', undefined)).toEqual(['needs_you', 'done_today', 'team', 'quick_actions']);
    expect(sectionsFor('compute', undefined)).toEqual(['computers', 'needs_you', 'team']);
    expect(sectionsFor('usage', undefined)).toEqual(['spend', 'usage']);
    // W04-30: the business sections follow their own topics.
    expect(sectionsFor('funnel', undefined)).toEqual(['revenue', 'inbound', 'by_category']);
    expect(sectionsFor('contentlab', undefined)).toEqual(['audience']);
    expect(sectionsFor('brain', undefined)).toEqual(['brain', 'kpis']);
    expect(sectionsFor('studio', undefined)).toEqual(['outputs', 'done_today', 'quick_actions']);
    expect(sectionsFor('settings', undefined)).toEqual(['checklist', 'team']);
  });

  it('refreshes settings.* activity only', () => {
    expect(sectionsFor('activity', undefined, 'settings.department_created')).toEqual(['checklist', 'team']);
    expect(sectionsFor('activity', undefined, 'agents.run')).toEqual([]);
  });

  it('leaves topics Home does not read alone', () => {
    for (const t of ['skills'] as const) expect(sectionsFor(t, payload())).toEqual([]);
    for (const t of FOS_TOPICS) expect(Array.isArray(sectionsFor(t, payload()))).toBe(true);
    expect(Object.keys(TOPIC_SECTIONS).every((t) => (FOS_TOPICS as readonly string[]).includes(t))).toBe(true);
  });

  it('refreshes connections only where a Set up shows, plus quick actions', () => {
    expect(sectionsFor('connections', payload())).toEqual(['quick_actions', 'kpis']);
    const p = payload({
      computers: {
        ...meta,
        state: 'not_configured',
        setup: { slug: 'miosa', href: setupHrefFor('miosa') },
        data: {
          rows: [],
          per_hour_cents: null,
          without_rate: 0,
          cloud_usable: false,
          own_mac_registered: false,
        },
      },
      spend: {
        ...meta,
        state: 'ready',
        data: {
          period_start: '',
          period_end: '',
          tz: 'UTC',
          known_cents: 0,
          unpriced_events: 0,
          by_kind: [],
          budget: null,
          credits: null,
          credits_state: 'not_configured',
          billing: null,
          billing_state: null,
        },
      },
      checklist: {
        ...meta,
        state: 'ready',
        data: {
          verified: 0,
          marked: 0,
          open: 1,
          total: 1,
          required_open: 1,
          setup_href: '/settings/setup',
          steps: [
            {
              id: 'a',
              title: 'A',
              detail: '',
              kind: 'auto',
              status: 'open',
              required: true,
              href: null,
              setup: { slug: 'llm', href: setupHrefFor('llm') },
            },
          ],
        },
      },
    });
    expect(sectionsWithSetup(p.sections)).toEqual(['spend', 'computers', 'checklist']);
    expect(sectionsFor('connections', p)).toEqual(['spend', 'computers', 'quick_actions', 'checklist', 'kpis']);
  });
});

describe('the debounce', () => {
  it('collects a burst into one refetch after 500 ms of quiet', () => {
    vi.useFakeTimers();
    try {
      const flush = vi.fn();
      const d = createDebouncer(flush);
      d.add(sectionsFor('compute', undefined));
      vi.advanceTimersByTime(DEBOUNCE_MS - 100);
      d.add(sectionsFor('usage', undefined));
      vi.advanceTimersByTime(DEBOUNCE_MS - 1);
      expect(flush).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(flush).toHaveBeenCalledTimes(1);
      // in payload order, each once
      expect(flush).toHaveBeenCalledWith(['needs_you', 'spend', 'computers', 'team', 'usage']);
      d.add([]);
      vi.advanceTimersByTime(DEBOUNCE_MS * 2);
      expect(flush).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
