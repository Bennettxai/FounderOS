/**
 * Opt-in: the BUILD chat path against the real `claude` CLI (ChatRunner +
 * argv + stream-json parser + the transcript reducer, spawned the way main.ts
 * spawns it). Skipped unless FOUNDEROS_WORKSPACE_LIVE_CLAUDE=1, because it starts
 * real claude runs (four tiny ones over three tests, in a temp folder, no
 * tools needed). `npm test` and `npm run smoke` never start claude.
 *
 * Besides the answers, it checks token streaming as the CLI really does it:
 * text arrives as deltas first, the deltas of a message add up to the
 * complete text that follows, and the transcript shows that text once.
 */
import { spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ChatRunner } from '../src/main/chat/runner';
import { stripRuntimeEnv } from '../src/main/pty/env';
import { candidateDirs, findBinary } from '../src/main/shell-path';
import { chatReducer, initialChat, type ChatState } from '../src/renderer/build/chat-log';
import type { ChatEvent } from '../src/shared/stream-json';

const LIVE = process.env.FOUNDEROS_WORKSPACE_LIVE_CLAUDE === '1';

const isExecutable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

function setup() {
  const claude = findBinary('claude', candidateDirs(process.env.PATH, os.homedir()), isExecutable);
  const events: ChatEvent[] = [];
  const runner = new ChatRunner({
    spawn: (file, args, opts) => spawn(file, args, { cwd: opts.cwd, env: opts.env, stdio: 'pipe', detached: true }),
    resolveClaude: async () => claude,
    env: () => stripRuntimeEnv(process.env),
    emit: (_owner, _runId, event) => events.push(event),
    signalGroup: (pid, sig) => process.kill(-pid, sig),
  });
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'founderos-live-chat-'));
  return { claude, events, runner, cwd };
}

async function until<T>(probe: () => T | undefined, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = probe();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

type Text = Extract<ChatEvent, { kind: 'text' }>;
type Delta = Extract<ChatEvent, { kind: 'text-delta' }>;

const exitOf = (events: ChatEvent[]) => events.find((e): e is Extract<ChatEvent, { kind: 'exit' }> => e.kind === 'exit');
const finals = (events: ChatEvent[]) => events.filter((e): e is Text => e.kind === 'text');
const deltas = (events: ChatEvent[]) => events.filter((e): e is Delta => e.kind === 'text-delta');
const textOf = (events: ChatEvent[]) =>
  finals(events)
    .map((e) => e.text)
    .join('\n');

/** The transcript the panel would show for these events. */
function transcript(events: ChatEvent[]): ChatState {
  let s = chatReducer(chatReducer(initialChat, { type: 'send', text: 'x' }), { type: 'started', runId: 'run-live' });
  for (const event of events) s = chatReducer(s, { type: 'event', runId: 'run-live', event });
  return s;
}
const shown = (events: ChatEvent[]) =>
  transcript(events)
    .items.filter((i) => i.kind === 'assistant')
    .map((i) => i.text)
    .join('\n\n');

/** With --include-partial-messages every complete text is preceded by deltas that add up to it. */
function expectStreamed(events: ChatEvent[]): void {
  expect(deltas(events).length, 'text deltas').toBeGreaterThan(0);
  for (const final of finals(events)) {
    expect(final.messageId, 'a complete text names its message').toMatch(/^msg_/);
    const before = events.slice(0, events.indexOf(final));
    const streamed = deltas(before)
      .filter((d) => d.messageId === final.messageId)
      .map((d) => d.text)
      .join('');
    expect(streamed.endsWith(final.text), `deltas of ${final.messageId} end with its complete text`).toBe(true);
  }
  // The panel shows each text once: the complete text replaced the streamed one.
  expect(shown(events)).toBe(finals(events).map((f) => f.text).join('\n\n'));
}

describe.skipIf(!LIVE)('live: claude -p through ChatRunner', () => {
  test('streams text and a result, and a follow-up resumes the conversation', async () => {
    const { claude, events, runner, cwd } = setup();
    expect(claude, 'claude on PATH').not.toBeNull();

    const first = await runner.start(1, { message: 'Reply with exactly one word: pong', sessionId: null, cwd });
    expect(first.ok).toBe(true);
    const exit1 = await until(() => exitOf(events), 120_000);
    expect(exit1).toMatchObject({ code: 0, cancelled: false });
    const init = events.find((e): e is Extract<ChatEvent, { kind: 'init' }> => e.kind === 'init');
    expect(init?.sessionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(textOf(events)).toMatch(/pong/i);
    expect(events.find((e) => e.kind === 'result')).toMatchObject({ kind: 'result', ok: true });
    expectStreamed(events);
    expect(shown(events).match(/pong/gi)).toHaveLength(1);

    const second: ChatEvent[] = [];
    events.length = 0;
    const next = await runner.start(1, {
      message: 'What single word did you reply with just before this? Answer with only that word.',
      sessionId: init!.sessionId,
      cwd,
    });
    expect(next.ok).toBe(true);
    await until(() => exitOf(events), 120_000);
    second.push(...events);
    expect(exitOf(second)).toMatchObject({ code: 0, cancelled: false });
    expect(textOf(second)).toMatch(/pong/i);
  }, 300_000);

  test('a leading dash in the message is text, not a flag, and a Markdown answer streams in pieces', async () => {
    const { events, runner, cwd } = setup();
    const r = await runner.start(1, {
      message: '--version is not a flag here. Reply with only a Markdown bullet list of three short items; the first item is exactly: dash-ok',
      sessionId: null,
      cwd,
    });
    expect(r.ok).toBe(true);
    await until(() => exitOf(events), 120_000);
    expect(exitOf(events)).toMatchObject({ code: 0 });
    expect(textOf(events)).toMatch(/dash-ok/i);
    expectStreamed(events);
    // A list of three items is long enough to arrive in more than one piece.
    expect(deltas(events).length).toBeGreaterThan(1);
    expect(shown(events)).toMatch(/^[-*] /m);
  }, 180_000);

  test('cancel mid-stream ends the run promptly and keeps what had arrived', async () => {
    const { events, runner, cwd } = setup();
    const r = await runner.start(1, { message: 'Count from 1 to 400, one number per line.', sessionId: null, cwd });
    if (!r.ok) throw new Error(r.error);
    await until(() => events.find((e) => e.kind === 'text-delta'), 90_000);
    const t0 = Date.now();
    expect(runner.cancel(1, r.runId)).toBe(true);
    const exit = await until(() => exitOf(events), 15_000);
    expect(exit.cancelled).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(events.some((e) => e.kind === 'result')).toBe(false);

    const s = transcript(events);
    expect(s.running).toBe(false);
    const partial = s.items.find((i) => i.kind === 'assistant');
    expect(partial).toMatchObject({ streaming: false });
    expect(partial?.kind === 'assistant' && partial.text).toMatch(/1/);
    expect(s.items.at(-1)).toMatchObject({ kind: 'notice', text: 'Cancelled.' });
  }, 150_000);
});
