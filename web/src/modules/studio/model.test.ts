import { describe, expect, it } from 'vitest';
import {
  age,
  briefLines,
  captionProblems,
  clock,
  costLine,
  displayStage,
  duration,
  entryRefusal,
  isFakeWorker,
  parseRef,
  perHour,
  refKey,
  refLink,
  runLine,
  sortNotes,
  splitRefs,
  undoLeft,
  workerState,
} from './model';

describe('clock and durations (§3.11)', () => {
  it('reads m:ss, hours only when needed', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(14_000)).toBe('0:14');
    expect(clock(61_999)).toBe('1:01');
    expect(clock(3_723_000)).toBe('1:02:03');
    expect(clock(null)).toBe('0:00');
  });
  it('an unknown duration is absent, never 0:00', () => {
    expect(duration(null)).toBeNull();
    expect(duration(42.4)).toBe('0:42');
  });
});

describe('stages (§6.2)', () => {
  it('maps the stored stage to the five display names', () => {
    expect(displayStage({ display_stage: 'review' }).label).toBe('Review');
    expect(displayStage({ stage: 'approved' }).label).toBe('Finished');
    expect(displayStage({ stage: 'review', open_jobs: 1 }).label).toBe('In progress');
    expect(displayStage({ stage: 'posted', open_jobs: 1 }).label).toBe('Posted');
    expect(displayStage({}).label).toBe('Raw');
  });
});

describe('notes (§6.3)', () => {
  it('sorts general notes first, then by time', () => {
    const n = (at_ms: number | null, created_at: string) => ({ at_ms, status: 'open', created_at });
    expect(sortNotes([n(14000, 'b'), n(null, 'c'), n(2000, 'a'), n(14000, 'a')]).map((x) => [x.at_ms, x.created_at])).toEqual([
      [null, 'c'],
      [2000, 'a'],
      [14000, 'a'],
      [14000, 'b'],
    ]);
  });
});

describe('refs (§3.10, §7.2)', () => {
  it('parses and prints <kind>:<id>', () => {
    expect(parseRef('edit:abc-1')).toEqual({ kind: 'edit', id: 'abc-1' });
    expect(parseRef('board:abc')).toBeNull();
    expect(parseRef('edit:')).toBeNull();
    expect(refKey({ kind: 'shot', id: 's1' })).toBe('shot:s1');
  });
  it('turns fos-ref links into chips with version and time, and leaves malformed ones as text', () => {
    const segs = splitRefs('Look at [Austin reel v3 · 0:14](fos-ref:edit/e1?v=3&t=14000) and [bad](fos-ref:nope/x) now');
    expect(segs).toEqual([
      { kind: 'text', text: 'Look at ' },
      { kind: 'ref', label: 'Austin reel v3 · 0:14', ref: { kind: 'edit', id: 'e1', version: 3, at_ms: 14000 } },
      { kind: 'text', text: ' and [bad](fos-ref:nope/x) now' },
    ]);
    expect(refLink('Austin [reel]', { kind: 'edit', id: 'e1', version: 2 })).toBe('[Austin reel](fos-ref:edit/e1?v=2)');
  });
});

describe('cost lines (§3.9) and machines (§6.5)', () => {
  const w = (o: object) => ({ name: 'Studio worker 2', kind: 'cloud', cents_per_hour: 120, state: 'idle', ...o });
  it('says the Mac costs nothing, a cloud worker its rate, an unknown rate in words', () => {
    expect(costLine(w({ name: 'the mini', kind: 'mac', cents_per_hour: null }))).toBe('Runs on the mini. No compute cost.');
    expect(costLine(w({ state: 'asleep' }), 60)).toBe('Wakes Studio worker 2: about $1.20/h while it runs (est. $0.60)');
    expect(costLine(w({ cents_per_hour: null }))).toBe("Studio worker 2 hasn't reported its rate. It bills by the hour while it runs.");
    expect(perHour(null)).toBeNull();
  });
  it('words worker states with the offline age, and spots fake workers', () => {
    const now = Date.parse('2026-11-23T12:00:00Z');
    expect(workerState({ state: 'offline', last_seen_at: '2026-11-23T10:00:00Z', fake: false, behind: false }, now).label).toBe('Offline 2 h');
    expect(workerState({ state: 'busy', last_seen_at: null, fake: false, behind: false }, now)).toMatchObject({ label: 'Busy', live: true });
    expect(isFakeWorker({ fake: false, bundle_version: 'fake-1' })).toBe(true);
    expect(age('2026-11-20T12:00:00Z', now)).toBe('3 days');
  });
});

describe('running line (§3.3)', () => {
  const r = { phase: 'Rendering', phase_index: 3, phase_count: 5, unit: 'frames', done: 1200, total: 2400, pct: 0.5, eta_s: null as number | null };
  it('shows units and pct, the eta only when sent, and the step alone with no unit', () => {
    expect(runLine(r)).toBe('Rendering · 1,200 / 2,400 frames · 50%');
    expect(runLine({ ...r, eta_s: 90 })).toBe('Rendering · 1,200 / 2,400 frames · 50% · ~2 min');
    expect(runLine({ ...r, unit: null, done: null, total: null, pct: null })).toBe('Rendering · step 3 of 5');
  });
});

describe('undo, brief, calendar and captions', () => {
  const now = Date.parse('2026-11-23T12:00:00Z');
  it('counts Undo down and hides it when expired', () => {
    expect(undoLeft('2026-11-23T12:09:30Z', now)).toBe('Undo · 9:30 left');
    expect(undoLeft('2026-11-23T11:59:00Z', now)).toBeNull();
  });
  it('orders brief lines and drops zero lines', () => {
    expect(briefLines([{ key: 'due', count: 1 }, { key: 'questions', count: 2 }, { key: 'failed', count: 0 }]).map((l) => l.key)).toEqual(['questions', 'due']);
  });
  it('words the calendar 409s', () => {
    expect(entryRefusal('slot_full', 'x')).toBe('That day already has 2 posts');
    expect(entryRefusal('already_placed', 'x')).toBe('Already on the calendar');
    expect(entryRefusal('platform_not_connected: instagram', 'x')).toBe('Instagram has no Zernio account');
  });
  it('checks caption length and member link hosts', () => {
    expect(captionProblems('see https://youtu.be/x', ['youtu.be'])).toEqual([]);
    expect(captionProblems('see https://evil.example/x', ['instagram.com'])).toEqual(["Links to evil.example aren't allowed."]);
  });
});
