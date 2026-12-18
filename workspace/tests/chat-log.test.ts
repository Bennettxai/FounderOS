import { describe, expect, test } from 'vitest';
import { chatReducer, initialChat, runIndicator, type ChatAction, type ChatState } from '../src/renderer/build/chat-log';
import type { ChatEvent } from '../src/shared/stream-json';

const run = (actions: ChatAction[], from: ChatState = initialChat) => actions.reduce(chatReducer, from);
const ev = (event: ChatEvent, runId = 'run-1'): ChatAction => ({ type: 'event', runId, event });
const SID = '0b7c4a52-5a8e-4f63-9d3e-2f1b6c9a7d10';

/** A complete text block, as the CLI prints it with or without partial messages. */
const text = (t: string, messageId: string | null = null): ChatAction => ev({ kind: 'text', text: t, messageId });
/** A streamed piece of text block `index` of message `messageId`. */
const delta = (t: string, messageId: string | null = 'msg_a', index = 0, runId = 'run-1'): ChatAction =>
  ev({ kind: 'text-delta', messageId, index, text: t }, runId);
const START: ChatAction[] = [
  { type: 'send', text: 'x' },
  { type: 'started', runId: 'run-1' },
];
const assistants = (s: ChatState) => s.items.filter((i) => i.kind === 'assistant');

const result = (over: Partial<Extract<ChatEvent, { kind: 'result' }>> = {}): ChatEvent => ({
  kind: 'result',
  ok: true,
  text: 'Done.',
  sessionId: SID,
  costUsd: 0.0123,
  durationMs: 12_400,
  turns: 3,
  denied: [],
  ...over,
});

describe('chatReducer', () => {
  test('a run: the message, streamed text, tools, a result, then idle', () => {
    const s = run([
      { type: 'send', text: 'what changed?' },
      { type: 'started', runId: 'run-1' },
      ev({ kind: 'init', sessionId: SID, model: 'claude-x', cwd: '/repo' }),
      text('Looking.'),
      ev({ kind: 'tool', name: 'Bash', detail: 'git log --oneline' }),
      text('Two commits.'),
      text('Both small.'),
      ev(result()),
      ev({ kind: 'exit', code: 0, signal: null, cancelled: false }),
    ]);
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'assistant', 'result']);
    expect(s.items[3]).toMatchObject({ kind: 'assistant', text: 'Two commits.\n\nBoth small.' });
    expect(s.items[4]).toMatchObject({ kind: 'result', ok: true, denied: [] });
    expect(s.sessionId).toBe(SID);
    expect(s.running).toBe(false);
    expect(s.runId).toBeNull();
  });

  test('the result line is short and honest about cost and time', () => {
    const s = run([{ type: 'send', text: 'x' }, { type: 'started', runId: 'run-1' }, ev(result())]);
    expect(s.items.at(-1)).toMatchObject({ summary: '3 turns · 12.4 s · $0.0123' });
  });

  test('tools that needed permission are listed, since headless runs cannot ask', () => {
    const s = run([{ type: 'send', text: 'x' }, { type: 'started', runId: 'run-1' }, ev(result({ denied: ['Bash', 'Write'] }))]);
    expect(s.items.at(-1)).toMatchObject({ kind: 'result', denied: ['Bash', 'Write'] });
  });

  test('an error result shows its message', () => {
    const s = run([
      { type: 'send', text: 'x' },
      { type: 'started', runId: 'run-1' },
      ev(result({ ok: false, text: 'Credit balance is too low' })),
    ]);
    expect(s.items.at(-1)).toMatchObject({ kind: 'notice', tone: 'err', text: 'Credit balance is too low' });
  });

  test('a cancelled run says so', () => {
    const s = run([
      { type: 'send', text: 'x' },
      { type: 'started', runId: 'run-1' },
      ev({ kind: 'exit', code: null, signal: 'SIGTERM', cancelled: true }),
    ]);
    expect(s.items.at(-1)).toMatchObject({ kind: 'notice', tone: 'warn', text: 'Cancelled.' });
    expect(s.running).toBe(false);
  });

  test('a crash without a result says how it ended', () => {
    const s = run([
      { type: 'send', text: 'x' },
      { type: 'started', runId: 'run-1' },
      ev({ kind: 'stderr', text: 'Error: not logged in' }),
      ev({ kind: 'exit', code: 1, signal: null, cancelled: false }),
    ]);
    expect(s.items.slice(-2)).toMatchObject([
      { kind: 'notice', tone: 'err', text: 'Error: not logged in' },
      { kind: 'notice', tone: 'err', text: 'claude exited with code 1' },
    ]);
  });

  test('a send that could not start returns to idle with the reason', () => {
    const s = run([{ type: 'send', text: 'x' }, { type: 'rejected', error: 'The claude CLI was not found on PATH.' }]);
    expect(s.running).toBe(false);
    expect(s.items.at(-1)).toMatchObject({ kind: 'notice', tone: 'err', text: 'The claude CLI was not found on PATH.' });
  });

  test('events from another run are ignored', () => {
    const before = run([{ type: 'send', text: 'x' }, { type: 'started', runId: 'run-2' }]);
    const after = run([ev({ kind: 'text', text: 'stale', messageId: null }, 'run-1'), ev({ kind: 'exit', code: 0, signal: null, cancelled: false }, 'run-1')], before);
    expect(after).toEqual(before);
  });

  test('a run id that arrives after a reset is not adopted', () => {
    const s = run([{ type: 'send', text: 'x' }, { type: 'reset' }, { type: 'started', runId: 'run-1' }, text('late')]);
    expect(s.runId).toBeNull();
    expect(s.running).toBe(false);
    expect(s.items).toEqual([]);
  });

  test('reset starts a new conversation', () => {
    const s = run([{ type: 'send', text: 'x' }, { type: 'started', runId: 'run-1' }, ev(result()), { type: 'reset' }]);
    expect(s.items).toEqual([]);
    expect(s.sessionId).toBeNull();
    expect(s.running).toBe(false);
  });

  test('every item has a unique id', () => {
    const s = run([
      { type: 'send', text: 'a' },
      { type: 'started', runId: 'run-1' },
      text('b'),
      ev({ kind: 'tool', name: 'Read', detail: 'x.ts' }),
      ev(result()),
    ]);
    expect(new Set(s.items.map((i) => i.id)).size).toBe(s.items.length);
  });
});

describe('chatReducer: token streaming', () => {
  test('deltas grow one assistant message; the complete text then replaces them', () => {
    const streaming = run([...START, delta('Hel'), delta('lo, wor')]);
    expect(assistants(streaming)).toMatchObject([{ kind: 'assistant', text: 'Hello, wor', streaming: true }]);

    // The complete text wins even where it differs from what was streamed.
    const done = run([text('Hello, world.', 'msg_a')], streaming);
    expect(assistants(done)).toMatchObject([{ kind: 'assistant', text: 'Hello, world.', streaming: false }]);
    expect(assistants(done)[0]!.id).toBe(assistants(streaming)[0]!.id);
  });

  test('a run from a CLI that sends no partial messages reads as before', () => {
    const s = run([...START, text('Looking.', 'msg_a'), text('Two commits.', 'msg_b'), text('Both small.', 'msg_b'), ev(result())]);
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'result']);
    expect(assistants(s)).toMatchObject([{ text: 'Looking.\n\nTwo commits.\n\nBoth small.', streaming: false }]);
  });

  test('two text blocks around a tool call, as the CLI really orders them', () => {
    // Message A: thinking (index 0, never shown), text (index 1), tool_use (index 2). Message B: text (index 0).
    const s = run([
      ...START,
      ev({ kind: 'init', sessionId: SID, model: 'claude-x', cwd: '/repo' }),
      delta("I'", 'msg_a', 1),
      delta('ll look.', 'msg_a', 1),
      text("I'll look.", 'msg_a'),
      ev({ kind: 'tool', name: 'Bash', detail: 'find . -name "*.md"' }),
      delta('## Result', 'msg_b', 0),
      delta('\n\n- one', 'msg_b', 0),
      text('## Result\n\n- one', 'msg_b'),
      ev(result()),
      ev({ kind: 'exit', code: 0, signal: null, cancelled: false }),
    ]);
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'assistant', 'result']);
    expect(assistants(s)).toMatchObject([
      { text: "I'll look.", streaming: false },
      { text: '## Result\n\n- one', streaming: false },
    ]);
  });

  test('a message that streams two text blocks and only then prints them complete', () => {
    const streaming = run([...START, delta('First.', 'msg_a', 0), delta('Sec', 'msg_a', 2)]);
    expect(assistants(streaming)).toMatchObject([{ text: 'First.\n\nSec', streaming: true }]);
    const done = run([text('First!', 'msg_a'), text('Second!', 'msg_a')], streaming);
    expect(assistants(done)).toMatchObject([{ text: 'First!\n\nSecond!', streaming: false }]);
  });

  test('cancel mid-stream keeps what arrived and stops the stream', () => {
    const s = run([...START, delta('Counting: 1, 2, '), ev({ kind: 'exit', code: null, signal: 'SIGTERM', cancelled: true })]);
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'notice']);
    expect(assistants(s)).toMatchObject([{ text: 'Counting: 1, 2, ', streaming: false }]);
    expect(s.items.at(-1)).toMatchObject({ kind: 'notice', tone: 'warn', text: 'Cancelled.' });
    expect(s.running).toBe(false);
  });

  test('deltas from a stale run are dropped', () => {
    const before = run([{ type: 'send', text: 'x' }, { type: 'started', runId: 'run-2' }]);
    expect(run([delta('stale', 'msg_a', 0, 'run-1')], before)).toEqual(before);
  });

  test('a delta that arrives after its block was completed is dropped, not added again', () => {
    const s = run([...START, delta('Hello'), text('Hello', 'msg_a'), delta('Hello')]);
    expect(assistants(s)).toMatchObject([{ text: 'Hello', streaming: false }]);
  });

  test('a delta with no message id is still replaced by the complete text', () => {
    const s = run([...START, delta('Hel', null), delta('lo', null), text('Hello', 'msg_a')]);
    expect(assistants(s)).toMatchObject([{ text: 'Hello', streaming: false }]);
  });

  test('a complete text for another message does not swallow an open stream', () => {
    const s = run([...START, delta('From A', 'msg_a'), text('From B', 'msg_b')]);
    expect(assistants(s)).toMatchObject([{ text: 'From A\n\nFrom B' }]);
  });

  test('a new message after a finished run starts with nothing streaming', () => {
    const s = run([
      ...START,
      delta('partial'),
      ev({ kind: 'exit', code: 1, signal: null, cancelled: false }),
      { type: 'send', text: 'again' },
      { type: 'started', runId: 'run-2' },
      ev({ kind: 'text', text: 'Fresh.', messageId: 'msg_a' }, 'run-2'),
    ]);
    expect(assistants(s)).toMatchObject([{ text: 'partial' }, { text: 'Fresh.' }]);
  });
});

describe('runIndicator: what the panel shows while a run is going', () => {
  test('"working" until the first text or tool line, then a caret, then nothing', () => {
    const waiting = run(START);
    expect(runIndicator(waiting)).toBe('working');
    expect(runIndicator(run([ev({ kind: 'init', sessionId: SID, model: null, cwd: null })], waiting))).toBe('working');
    expect(runIndicator(run([delta('H')], waiting))).toBe('caret');
    expect(runIndicator(run([ev({ kind: 'tool', name: 'Read', detail: 'a.ts' })], waiting))).toBe('caret');
    expect(runIndicator(run([delta('H'), ev({ kind: 'exit', code: 0, signal: null, cancelled: false })], waiting))).toBe('idle');
    expect(runIndicator(initialChat)).toBe('idle');
  });

  test('an earlier answer does not count for the next message', () => {
    const s = run([
      ...START,
      text('First answer.'),
      ev({ kind: 'exit', code: 0, signal: null, cancelled: false }),
      { type: 'send', text: 'next' },
    ]);
    expect(runIndicator(s)).toBe('working');
  });
});
