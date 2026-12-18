import { describe, expect, test } from 'vitest';
import {
  ActivityResponseSchema,
  activityTone,
  latestEvents,
  latestPerAgent,
  oneLine,
  recentFor,
  type ActivityEvent,
} from '../src/shared/activity';

const ev = (agentId: string, at: string, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({
  kind: 'run',
  agentId,
  at,
  summary: `${agentId} ran`,
  ...extra,
});

describe('ActivityResponseSchema: what /api/agents/activity returns', () => {
  test('accepts runs, messages and broadcast replies', () => {
    const parsed = ActivityResponseSchema.parse({
      events: [
        { kind: 'run', agentId: 'a', at: '2026-12-10T23:00:18.690Z', summary: 'did a thing', ok: true },
        { kind: 'message', agentId: 'b', at: '2026-12-10T22:00:00.000Z', summary: 'said a thing' },
        { kind: 'broadcast', agentId: 'c', at: '2026-12-10T21:00:00.000Z', summary: 'replied', ok: false },
      ],
    });
    expect(parsed.events.map((e) => e.kind)).toEqual(['run', 'message', 'broadcast']);
    expect(parsed.events[1]!.ok).toBeUndefined();
  });

  test('a kind the mini adds later does not blank the feed', () => {
    const parsed = ActivityResponseSchema.parse({ events: [{ kind: 'handoff', agentId: 'a', at: 'x', summary: 's' }] });
    expect(parsed.events[0]!.kind).toBe('handoff');
  });

  test('an event without an agent is rejected', () => {
    expect(ActivityResponseSchema.safeParse({ events: [{ kind: 'run', at: 'x', summary: 's' }] }).success).toBe(false);
    expect(ActivityResponseSchema.safeParse({ nope: [] }).success).toBe(false);
  });
});

describe('latestEvents', () => {
  const events = [
    ev('a', '2026-12-10T10:00:00.000Z'),
    ev('b', '2026-12-10T12:00:00.000Z'),
    ev('c', 'not a date'),
    ev('d', '2026-12-10T11:00:00.000Z'),
  ];

  test('newest first, undated last, capped', () => {
    expect(latestEvents(events, 10).map((e) => e.agentId)).toEqual(['b', 'd', 'a', 'c']);
    expect(latestEvents(events, 2).map((e) => e.agentId)).toEqual(['b', 'd']);
  });

  test('does not reorder the input', () => {
    latestEvents(events, 10);
    expect(events[0]!.agentId).toBe('a');
  });
});

describe('latestPerAgent: the canvas feed', () => {
  test('one row per agent, its newest event, newest agents first', () => {
    const events = [
      ev('calls', '2026-12-10T12:00:00.000Z', { summary: 'calls latest' }),
      ev('calls', '2026-12-10T11:30:00.000Z', { summary: 'calls older' }),
      ev('stack', '2026-12-10T11:45:00.000Z', { summary: 'stack latest' }),
      ev('calls', '2026-12-10T11:00:00.000Z', { summary: 'calls oldest' }),
      ev('comms', '2026-12-10T09:00:00.000Z', { summary: 'comms latest' }),
    ];
    expect(latestPerAgent(events, 10).map((e) => e.summary)).toEqual(['calls latest', 'stack latest', 'comms latest']);
    expect(latestPerAgent(events, 2).map((e) => e.agentId)).toEqual(['calls', 'stack']);
    expect(latestPerAgent([], 5)).toEqual([]);
  });
});

describe('recentFor', () => {
  test("one agent's events, newest first, capped", () => {
    const events = [
      ev('a', '2026-12-10T10:00:00.000Z', { summary: 'first' }),
      ev('b', '2026-12-10T10:30:00.000Z'),
      ev('a', '2026-12-10T11:00:00.000Z', { summary: 'second' }),
      ev('a', '2026-12-10T12:00:00.000Z', { summary: 'third' }),
    ];
    expect(recentFor(events, 'a', 2).map((e) => e.summary)).toEqual(['third', 'second']);
    expect(recentFor(events, 'nobody', 5)).toEqual([]);
  });
});

describe('activityTone: the dot beside an event', () => {
  test('a failed run is red, a good one green, anything without a verdict is empty', () => {
    expect(activityTone(ev('a', 'x', { ok: false }))).toBe('err');
    expect(activityTone(ev('a', 'x', { ok: true }))).toBe('ok');
    expect(activityTone(ev('a', 'x', { kind: 'message' }))).toBe('off');
  });
});

describe('oneLine', () => {
  test('collapses whitespace and cuts long text with an ellipsis', () => {
    expect(oneLine('  two\n\nlines\there  ', 40)).toBe('two lines here');
    expect(oneLine('abcdefghij', 6)).toBe('abcde…');
    expect(oneLine('', 6)).toBe('');
  });
});
