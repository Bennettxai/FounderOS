import { describe, expect, it } from 'vitest';
import { activityColumns } from '@/components/ui/activity-grid';
import { activityDays, cellTitle, footnote, readAgo, short, WEEKS } from './model';

/** W04-15: the year grid's pure model, shared by Home and Usage. */

describe('activityDays', () => {
  it('hands the kit grid recorded levels, hollow unrecorded days and the burn as the value', () => {
    const d = activityDays({
      days: [
        { day: '2025-11-24', burn: 10, level: 1 },
        { day: '2025-11-30', burn: null, level: null }, // unrecorded: hollow
        { day: '2026-11-19', burn: 0, level: 0 }, // a recorded quiet day, the faintest step
        { day: '2026-11-25', burn: 4_200_000, level: 4 },
      ],
    });
    expect(d).toEqual([
      { date: '2025-11-24', level: 1, value: 10 },
      { date: '2025-11-30', level: null },
      { date: '2026-11-19', level: 0, value: 0 },
      { date: '2026-11-25', level: 4, value: 4_200_000 },
    ]);
  });

  it('lays them Monday first on 53 weeks ending today, nothing after today', () => {
    const cols = activityColumns(activityDays({ days: [{ day: '2025-11-24', burn: 10, level: 1 }] }), '2026-11-25', WEEKS);
    expect(cols).toHaveLength(WEEKS);
    expect(cols[0]![0]!.date).toBe('2025-11-24');
    expect(cols[0]![0]!.day?.level).toBe(1);
    // a day the server didn't send is not recorded
    expect(cols[0]![1]!.day).toEqual({ date: '2025-11-25', level: null });
    // Wednesday 25 Nov is today: Thursday to Sunday are future
    expect(cols[52]!.map((c) => c.future)).toEqual([false, false, false, true, true, true, true]);
  });
});

describe('words', () => {
  it('writes the tooltip', () => {
    expect(cellTitle('2026-11-18', 4_200_000)).toBe('Wed 18 Nov 2026 · 4.2M tokens');
    expect(cellTitle('2026-11-18', null)).toBe('Wed 18 Nov 2026 · Not recorded');
    expect(cellTitle(null, null)).toBe('');
  });

  it('shortens counts', () => {
    expect(short(1_534_000_000)).toBe('1.5B');
    expect(short(48_200_000)).toBe('48.2M');
    expect(short(753_000)).toBe('753K');
    expect(short(950)).toBe('950');
  });

  it('says how long ago it was read, from real times only', () => {
    const now = Date.parse('2026-11-25T12:00:00Z');
    expect(readAgo('2026-11-25T11:58:00Z', now)).toBe('Read 2 min ago.');
    expect(readAgo(null, now)).toBe('');
    expect(
      footnote(
        {
          footnote: 'Claude Code and Codex on 2 machines. Input, output and cache writes.',
          read_at: '2026-11-25T11:59:40Z',
        },
        now,
      ),
    ).toBe('Claude Code and Codex on 2 machines. Input, output and cache writes. Read just now.');
  });
});
