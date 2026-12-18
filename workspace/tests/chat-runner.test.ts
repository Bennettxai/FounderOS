import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ChatRunner, type ChildLike } from '../src/main/chat/runner';
import type { ChatEvent } from '../src/shared/stream-json';

class FakeChild extends EventEmitter implements ChildLike {
  pid = 4242;
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  constructor() {
    super();
    this.stdout.setEncoding('utf8');
    this.stderr.setEncoding('utf8');
  }
  finish(code: number | null, signal: NodeJS.Signals | null = null) {
    this.stdout.end();
    this.stderr.end();
    this.emit('close', code, signal);
  }
}

const flush = () => new Promise((r) => setImmediate(r));

function setup(claudePath: string | null = '/Users/b/.local/bin/claude', deltaBatchMs?: number) {
  const children: FakeChild[] = [];
  const spawns: Array<{ file: string; args: string[]; cwd: string; env: Record<string, string> }> = [];
  const events: Array<[number, string, ChatEvent]> = [];
  const groupSignals: Array<[number, string]> = [];
  const runner = new ChatRunner({
    spawn: (file, args, opts) => {
      spawns.push({ file, args, cwd: opts.cwd, env: opts.env });
      const c = new FakeChild();
      children.push(c);
      return c;
    },
    resolveClaude: async () => claudePath,
    env: () => ({ HOME: '/Users/b', PATH: '/usr/bin' }),
    emit: (owner, runId, event) => events.push([owner, runId, event]),
    signalGroup: (pid, sig) => groupSignals.push([pid, sig]),
    killGraceMs: 2000,
    ...(deltaBatchMs !== undefined ? { deltaBatchMs } : {}),
  });
  return { runner, children, spawns, events, groupSignals };
}

const kinds = (events: Array<[number, string, ChatEvent]>) => events.map(([, , e]) => e.kind);

describe('ChatRunner', () => {
  test('sends the full prompt and screen only on stdin, then closes it', async () => {
    const { runner, spawns, children } = setup();
    const message = '--help $(echo hello)\n💻 terminal screen\n';
    const r = await runner.start(1, { message, sessionId: null, cwd: '/repo' });
    expect(r).toEqual({ ok: true, runId: 'run-1' });
    expect(spawns[0]).toMatchObject({
      file: '/Users/b/.local/bin/claude',
      args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'],
      cwd: '/repo',
    });
    expect(children[0]!.stdin.writableEnded).toBe(true);
    expect(children[0]!.stdin.read().toString()).toBe(message);
  });

  test('an early pipe closure reports a failure and still drains the CLI error before exit', async () => {
    const { runner, children, events } = setup();
    await runner.start(1, { message: 'private', sessionId: null, cwd: '/repo' });
    const child = children[0]!;
    child.stdin.emit('error', new Error('write EPIPE'));
    child.stderr.write('CLI failed');
    child.finish(1);
    expect(kinds(events)).toEqual(['error', 'stderr', 'exit']);
    expect(runner.busy(1)).toBe(false);
  });

  test('streams parsed events to the window that asked, then the exit', async () => {
    const { runner, children, events } = setup();
    await runner.start(7, { message: 'hi', sessionId: null, cwd: '/repo' });
    const c = children[0]!;
    c.stdout.write('{"type":"system","subtype":"init","session_id":"s1"}\n{"type":"assistant","message":{"content":[{"type":"text","text":"Hel');
    c.stdout.write('lo"}]}}\n');
    c.stdout.write('{"type":"result","subtype":"success","result":"Hello","is_error":false}\n');
    await flush();
    c.finish(0);
    await flush();
    expect(events.every(([owner, runId]) => owner === 7 && runId === 'run-1')).toBe(true);
    expect(kinds(events)).toEqual(['init', 'text', 'result', 'exit']);
    expect(events.at(-1)![2]).toEqual({ kind: 'exit', code: 0, signal: null, cancelled: false });
  });

  describe('token streaming', () => {
    const textDelta = (text: string, index = 0) =>
      `${JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } },
        parent_tool_use_id: null,
        api_message_id: 'msg_a',
      })}\n`;
    const complete = (text: string) =>
      `${JSON.stringify({ type: 'assistant', message: { id: 'msg_a', content: [{ type: 'text', text }] }, parent_tool_use_id: null })}\n`;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    test('deltas that arrive together reach the window as one event, before the complete text', async () => {
      const { runner, children, events } = setup();
      await runner.start(1, { message: 'hi', sessionId: null, cwd: '/repo' });
      const c = children[0]!;
      c.stdout.write(textDelta('Hel') + textDelta('lo') + complete('Hello'));
      await flush();
      expect(events.map(([, , e]) => e)).toEqual([
        { kind: 'text-delta', messageId: 'msg_a', index: 0, text: 'Hello' },
        { kind: 'text', text: 'Hello', messageId: 'msg_a' },
      ]);
    });

    test('a pause in the stream sends what has arrived so far', async () => {
      const { runner, children, events } = setup(undefined, 5);
      await runner.start(1, { message: 'hi', sessionId: null, cwd: '/repo' });
      const c = children[0]!;
      c.stdout.write(textDelta('One ') + textDelta('two '));
      await wait(40);
      expect(events.map(([, , e]) => e)).toEqual([{ kind: 'text-delta', messageId: 'msg_a', index: 0, text: 'One two ' }]);
      c.stdout.write(textDelta('three'));
      await wait(40);
      expect(events).toHaveLength(2);
      expect(events[1]![2]).toEqual({ kind: 'text-delta', messageId: 'msg_a', index: 0, text: 'three' });
    });

    test('text still waiting when the run ends is sent before the exit', async () => {
      const { runner, children, events } = setup(undefined, 10_000);
      await runner.start(1, { message: 'hi', sessionId: null, cwd: '/repo' });
      children[0]!.stdout.write(textDelta('cut off'));
      await flush();
      children[0]!.finish(null, 'SIGTERM');
      await flush();
      expect(kinds(events)).toEqual(['text-delta', 'exit']);
    });
  });

  test('stderr is surfaced when the run fails', async () => {
    const { runner, children, events } = setup();
    await runner.start(1, { message: 'hi', sessionId: null, cwd: '/repo' });
    children[0]!.stderr.write('Error: not logged in\n');
    await flush();
    children[0]!.finish(1);
    await flush();
    expect(events.map(([, , e]) => e)).toContainEqual({ kind: 'stderr', text: 'Error: not logged in' });
    expect(events.at(-1)![2]).toMatchObject({ kind: 'exit', code: 1 });
  });

  test('says so when the claude binary is missing', async () => {
    const { runner, spawns } = setup(null);
    const r = await runner.start(1, { message: 'hi', sessionId: null, cwd: '/repo' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/claude/);
    expect(spawns).toEqual([]);
  });

  test('one run at a time per window', async () => {
    const { runner } = setup();
    await runner.start(1, { message: 'a', sessionId: null, cwd: '/repo' });
    const second = await runner.start(1, { message: 'b', sessionId: null, cwd: '/repo' });
    expect(second.ok).toBe(false);
    expect((await runner.start(2, { message: 'c', sessionId: null, cwd: '/repo' })).ok).toBe(true);
  });

  test('a follow-up resumes the session', async () => {
    const { runner, spawns, children } = setup();
    const id = '0b7c4a52-5a8e-4f63-9d3e-2f1b6c9a7d10';
    await runner.start(1, { message: 'more', sessionId: id, cwd: '/repo' });
    expect(spawns[0]!.args).toContain('--resume');
    expect(spawns[0]!.args).toContain(id);
    expect(spawns[0]!.args).not.toContain('more');
    expect(children[0]!.stdin.read().toString()).toBe('more');
  });

  describe('cancel', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    test('terminates the process group, escalates to SIGKILL, and reports a cancelled exit', async () => {
      const { runner, children, events, groupSignals } = setup();
      const r = await runner.start(1, { message: 'long job', sessionId: null, cwd: '/repo' });
      if (!r.ok) throw new Error('did not start');
      expect(runner.cancel(2, r.runId)).toBe(false); // not the owner
      expect(runner.cancel(1, r.runId)).toBe(true);
      children[0]!.stdin.emit('error', new Error('write EPIPE'));
      expect(events).toEqual([]);
      expect(groupSignals).toEqual([[4242, 'SIGTERM']]);
      vi.advanceTimersByTime(2000);
      expect(groupSignals).toEqual([
        [4242, 'SIGTERM'],
        [4242, 'SIGKILL'],
      ]);
      children[0]!.finish(null, 'SIGKILL');
      await vi.runAllTimersAsync();
      expect(events.at(-1)![2]).toEqual({ kind: 'exit', code: null, signal: 'SIGKILL', cancelled: true });
    });
  });

  test('a spawn error ends the run with an error event', async () => {
    const { runner, children, events } = setup();
    await runner.start(1, { message: 'hi', sessionId: null, cwd: '/repo' });
    children[0]!.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }));
    await flush();
    expect(kinds(events)).toEqual(['error', 'exit']);
    expect(runner.busy(1)).toBe(false);
  });
});

test('a page reload during CLI lookup abandons a pending prompt', async () => {
  const { runner, spawns } = setup();
  let current = true;
  const pending = runner.start(1, { message: 'prompt', sessionId: null, cwd: '/repo', current: () => current });
  current = false;
  expect(await pending).toMatchObject({ ok: false });
  expect(spawns).toHaveLength(0);
});
