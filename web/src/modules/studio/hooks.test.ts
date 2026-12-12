import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { mergeRunEvent, throttle, useJobStream, type LiveRun } from './job-stream';
import { isTyping, noteMarkers } from './player';
import { pasteCells } from './sheets/tracker';

describe('useJobStream merge (§5.5)', () => {
  it('starts from the snapshot, then steps reset the units and progress fills them', () => {
    let r = mergeRunEvent({}, 'snapshot', { id: 'r1', phase: 'Cutting', phase_index: 1, phase_count: 5, unit: 'steps', done: 3, total: 9 });
    expect(r).toMatchObject({ id: 'r1', phase: 'Cutting', done: 3 });
    r = mergeRunEvent(r, 'step', { phase: 'Rendering', phase_index: 3, phase_count: 5 });
    expect(r).toMatchObject({ phase: 'Rendering', phase_index: 3, unit: null, done: null, pct: null });
    r = mergeRunEvent(r, 'progress', { phase: 'Rendering', unit: 'frames', done: 600, total: 2400, pct: 0.25, eta_s: 40, message: 'Rendering' });
    expect(r).toMatchObject({ unit: 'frames', done: 600, pct: 0.25, eta_s: 40 });
    r = mergeRunEvent(r, 'question', { text: 'Use the second take?' });
    expect(r.question).toBe('Use the second take?');
    r = mergeRunEvent(r, 'answer', { answer: 'approved', by: 'u1' });
    expect(r.answer).toBe('approved');
    r = mergeRunEvent(r, 'outcome', { outcome: 'done', version: 4 });
    expect(r.outcome).toBe('done');
    expect(mergeRunEvent(r, 'nonsense', {})).toBe(r);
  });

  it('renders at most 4 times a second and keeps the latest value', () => {
    vi.useFakeTimers();
    let now = 0;
    const seen: number[] = [];
    const t = throttle<number>((v) => seen.push(v), 4, () => now);
    for (let i = 1; i <= 20; i++) {
      t.next(i);
      now += 10;
      vi.advanceTimersByTime(10);
    }
    vi.advanceTimersByTime(300);
    expect(seen[0]).toBe(1);
    expect(seen[seen.length - 1]).toBe(20);
    expect(seen.length).toBeLessThanOrEqual(2);
    vi.useRealTimers();
  });
});

describe('useJobStream (§3.10 run card)', () => {
  it('a finished run from the live data wins over the stream it closes', () => {
    const opened: string[] = [];
    class Silent {
      onmessage = null;
      onerror = null;
      onopen = null;
      readyState = 0;
      constructor(url: string) {
        opened.push(url);
      }
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    const open: LiveRun = { id: 'r1', job_id: 'j1', phase: 'Finishing', phase_index: 5, phase_count: 5, outcome: null };
    const { result, rerender } = renderHook(({ initial }) => useJobStream('j1', initial, { EventSource: Silent as unknown as typeof EventSource }), { initialProps: { initial: open } });
    expect(opened).toHaveLength(1);
    expect(result.current?.outcome).toBeNull();
    const done: LiveRun = { ...open, outcome: 'done' };
    rerender({ initial: done });
    expect(result.current?.outcome).toBe('done');
  });
});

describe('the player (§3.11)', () => {
  it('notes with a time become markers in seconds, toned by status, the status first in the label', () => {
    const m = noteMarkers([
      { id: 'n1', at_ms: 14000, status: 'open', body: 'Tighten this cut' },
      { id: 'n2', at_ms: 3000, status: 'cant_do', body: 'No b-roll' },
      { id: 'n3', at_ms: 5000, status: 'fixed' },
      { id: 'n4', at_ms: 6000, status: 'sent' },
      { id: 'n5', at_ms: null, status: 'open', body: 'Whole video' },
    ]);
    expect(m.map((x) => [x.id, x.t, x.tone])).toEqual([
      ['n1', 14, 'accent'],
      ['n2', 3, 'err'],
      ['n3', 5, 'ok'],
      ['n4', 6, 'warn'],
    ]);
    expect(m[0]!.label).toMatch(/^Open: Tighten this cut$/);
  });
  it('a text field keeps its keys', () => {
    const ta = document.createElement('textarea');
    expect(isTyping(ta)).toBe(true);
    expect(isTyping(document.createElement('div'))).toBe(false);
  });
});

describe('tracker paste (§6.9)', () => {
  it('fills right and down from the cell, into editable columns only', () => {
    const rows = [{ id: 'a' }, { id: 'b' }];
    const cols = [
      { key: 'name', editable: false },
      { key: 'notes', editable: true },
      { key: 'cta', editable: true },
    ];
    expect(pasteCells('one\tNIGHT\ntwo\tDAY\n', rows, cols, { row: 0, col: 1 })).toEqual([
      { row_id: 'a', column: 'notes', value: 'one' },
      { row_id: 'a', column: 'cta', value: 'NIGHT' },
      { row_id: 'b', column: 'notes', value: 'two' },
      { row_id: 'b', column: 'cta', value: 'DAY' },
    ]);
    expect(pasteCells('x\ty', rows, cols, { row: 1, col: 0 })).toEqual([{ row_id: 'b', column: 'notes', value: 'y' }]);
  });
});
