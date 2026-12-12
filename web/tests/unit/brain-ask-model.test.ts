import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDLE, TYPEAHEAD_DEBOUNCE_MS, createTypeahead, isTerminal, libSources, reduceAsk, startAsk, stripMarkers, traceSteps, type AskView } from '../../src/modules/brain/ask-model';

/** M07-U08: Ask's pure state: the stream fold, marker stripping, the trace, the type-ahead timing. */
const run = (events: [string, unknown][], from: AskView = startAsk('What is the growth retainer?')) => events.reduce((s, [event, data]) => reduceAsk(s, { event, data }), from);

describe('reduceAsk', () => {
  it('folds retrieval, sources, tokens, citations and done in order', () => {
    const v = run([
      ['retrieval', { stage: 'intent', data: {} }],
      ['retrieval', { stage: 'chunks', data: [] }],
      ['retrieval', { stage: 'chunks', data: [] }],
      ['sources', { sources: [{ n: 1, uri: 'optimal://a.md', title: 'A', l0_abstract: 'a' }] }],
      ['token', { text: 'It costs 5000 [1]' }],
      ['token', { text: ' and more [7].' }],
      ['citations', { used: [1], dropped: [7] }],
      ['done', { ask_id: 'x', elapsed_ms: 3, rag_source: 'chunks', usage: { tokens_in: 10, tokens_out: 4, cost_cents: null } }],
    ]);
    expect(v.stages).toEqual(['intent', 'chunks']);
    expect(v.sources).toHaveLength(1);
    expect(v.text).toBe('It costs 5000 [1] and more .');
    expect(v.used).toEqual([1]);
    expect(v.dropped).toEqual([7]);
    expect(v.status).toBe('done');
    expect(v.usage).toEqual({ tokens_in: 10, tokens_out: 4, cost_cents: null });
  });
  it('ends empty with the server message and no answer', () => {
    const v = run([
      ['retrieval', { stage: 'intent' }],
      ['empty', { message: 'Nothing in the brain matches that yet.' }],
    ]);
    expect(v.status).toBe('empty');
    expect(v.message).toBe('Nothing in the brain matches that yet.');
    expect(v.text).toBe('');
  });
  it('ends cancelled on a cancelled error, error otherwise', () => {
    expect(run([['error', { code: 'cancelled', message: 'The ask was cancelled.' }]]).status).toBe('cancelled');
    const e = run([['error', { code: 'oe_failed', message: 'OptimalEngine failed' }]]);
    expect(e.status).toBe('error');
    expect(e.message).toBe('OptimalEngine failed');
  });
  it('ignores unknown events and stages', () => {
    const v = run([['retrieval', { stage: 'weird' }], ['nope', {}]]);
    expect(v.stages).toEqual([]);
  });
  it('knows the terminal events', () => {
    expect(['done', 'empty', 'error'].every(isTerminal)).toBe(true);
    expect(isTerminal('token')).toBe(false);
  });
});

describe('stripMarkers', () => {
  it('drops only the listed markers', () => {
    expect(stripMarkers('a [1] b [9] c [42] [1]', [9, 42])).toBe('a [1] b  c  [1]');
    expect(stripMarkers('a [1]', [])).toBe('a [1]');
  });
});

describe('traceSteps', () => {
  it('runs the next stage while streaming and marks seen ones done', () => {
    const v = run([['retrieval', { stage: 'intent' }]]);
    const steps = traceSteps(v);
    expect(steps.find((s) => s.id === 'intent')?.status).toBe('done');
    expect(steps.find((s) => s.id === 'chunks')?.status).toBe('running');
    expect(steps.some((s) => s.id === 'wiki_hit')).toBe(false);
  });
  it('finishes every step when done', () => {
    const v = run([
      ['retrieval', { stage: 'intent' }],
      ['retrieval', { stage: 'chunks' }],
      ['retrieval', { stage: 'composing' }],
      ['sources', { sources: [] }],
      ['token', { text: 'x' }],
      ['done', {}],
    ]);
    expect(traceSteps(v).every((s) => s.status === 'done')).toBe(true);
  });
  it('skips writing on an empty answer', () => {
    const v = run([['retrieval', { stage: 'intent' }], ['empty', {}]]);
    expect(traceSteps(v).find((s) => s.id === 'answer')?.status).toBe('skipped');
  });
  it('is quiet before anything happens', () => {
    expect(traceSteps(IDLE).every((s) => s.status === 'pending')).toBe(true);
  });
});

describe('libSources', () => {
  it('maps to the library shape with web or file kinds', () => {
    expect(libSources([{ n: 1, uri: 'https://x.dev/a', title: 'A', l0_abstract: '' }, { n: 2, uri: 'optimal://b.md', title: 'B', l0_abstract: 'b' }])).toEqual([
      { n: 1, uri: 'https://x.dev/a', title: 'A', abstract: null, kind: 'web' },
      { n: 2, uri: 'optimal://b.md', title: 'B', abstract: 'b', kind: 'file' },
    ]);
  });
});

describe('createTypeahead', () => {
  afterEach(() => vi.useRealTimers());

  it('waits 150 ms, needs 2 characters, and cancels the in-flight request on each keystroke', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const calls: string[] = [];
    const results: string[] = [];
    let release: (v: string) => void = () => {};
    const t = createTypeahead<string>({
      run: (q, signal) => {
        calls.push(q);
        signals.push(signal);
        return new Promise<string>((r) => (release = r));
      },
      onResult: (q, r) => results.push(`${q}:${r}`),
    });
    t.input('p');
    vi.advanceTimersByTime(500);
    expect(calls).toEqual([]);
    t.input('pr');
    vi.advanceTimersByTime(TYPEAHEAD_DEBOUNCE_MS - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['pr']);
    t.input('pri');
    expect(signals[0].aborted).toBe(true);
    release('late');
    await Promise.resolve();
    expect(results).toEqual([]);
    vi.advanceTimersByTime(TYPEAHEAD_DEBOUNCE_MS);
    expect(calls).toEqual(['pr', 'pri']);
    release('ok');
    await Promise.resolve();
    await Promise.resolve();
    expect(results).toEqual(['pri:ok']);
  });

  it('clears under the minimum and drops results after cancel', async () => {
    vi.useFakeTimers();
    let cleared = 0;
    const results: string[] = [];
    const t = createTypeahead<string>({ run: async () => 'r', onResult: (q, r) => results.push(r), onClear: () => cleared++ });
    t.input('a');
    t.input(' ');
    expect(cleared).toBe(2);
    t.input('abc');
    t.cancel();
    vi.advanceTimersByTime(1000);
    await Promise.resolve();
    expect(results).toEqual([]);
  });
});
