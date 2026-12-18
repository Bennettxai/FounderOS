import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { ChatRunner } from '../src/main/chat/runner';
import {
  chatProcess,
  REPLAY_CLAUDE,
  SMOKE_CHAT_RECORDING_ENV,
  smokeRecordingPath,
  type ChatProcess,
} from '../src/main/chat/wiring';
import { createStreamParser, type ChatEvent } from '../src/shared/stream-json';

const RECORDING = readFileSync(join(__dirname, 'fixtures', 'chat-stream-partial.jsonl'), 'utf8');

/** The real claude: every way of reaching it fails the test. */
function forbiddenReal(): ChatProcess {
  const never = (what: string) =>
    vi.fn(() => {
      throw new Error(`a smoke run must never ${what}`);
    });
  return {
    spawn: never('spawn claude') as unknown as ChatProcess['spawn'],
    locate: never('look for claude on PATH') as unknown as ChatProcess['locate'],
    signalGroup: never('signal a process group') as unknown as ChatProcess['signalGroup'],
  };
}

/** A ChatRunner wired the way main.ts wires it. */
function runnerOver(on: ChatProcess) {
  const events: ChatEvent[] = [];
  const runner = new ChatRunner({
    spawn: on.spawn,
    resolveClaude: async () => (await on.locate()).path,
    env: () => ({ PATH: '/usr/bin' }),
    emit: (_owner, _runId, event) => events.push(event),
    signalGroup: on.signalGroup,
    deltaBatchMs: 1,
  });
  return { runner, events };
}

async function until(probe: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

const shape = (events: ChatEvent[]) => events.map((e) => e.kind).join(' ').replace(/(text-delta ?)+/g, 'deltas ');
const hasExit = (events: ChatEvent[]) => events.some((e) => e.kind === 'exit');

describe('chatProcess: what the chat runs on', () => {
  test('outside a smoke run it is the real claude, untouched', () => {
    const real = forbiddenReal();
    expect(chatProcess({ smoke: false, real, recording: () => RECORDING })).toBe(real);
  });

  describe('in a smoke run', () => {
    test('a message plays back the recording; claude is never looked up, spawned or signalled', async () => {
      const real = forbiddenReal();
      const on = chatProcess({ smoke: true, real, recording: () => RECORDING, replay: { everyMs: 1 } });
      const { runner, events } = runnerOver(on);

      expect(await on.locate()).toEqual({ path: REPLAY_CLAUDE, searched: [] });
      const started = await runner.start(1, { message: 'anything at all', sessionId: null, cwd: '/nowhere' });
      expect(started).toEqual({ ok: true, runId: 'run-1' });
      await until(() => hasExit(events));

      expect(shape(events)).toBe('init deltas text tool deltas text result exit');
      expect(events.at(-1)).toEqual({ kind: 'exit', code: 0, signal: null, cancelled: false });
      expect(real.spawn).not.toHaveBeenCalled();
      expect(real.locate).not.toHaveBeenCalled();
      expect(real.signalGroup).not.toHaveBeenCalled();
    });

    test('the recording arrives in pieces that cut lines in half, and still reads the same', async () => {
      const whole = RECORDING.split('\n').flatMap(createStreamParser());
      const on = chatProcess({ smoke: true, real: forbiddenReal(), recording: () => RECORDING, replay: { everyMs: 0, chunkChars: 97 } });
      const { runner, events } = runnerOver(on);
      await runner.start(1, { message: 'x', sessionId: null, cwd: '/nowhere' });
      await until(() => hasExit(events));

      const text = (list: ChatEvent[], kind: 'text' | 'text-delta') =>
        list.filter((e): e is Extract<ChatEvent, { kind: 'text' | 'text-delta' }> => e.kind === kind).map((e) => e.text).join('');
      expect(text(events, 'text')).toBe(text(whole, 'text'));
      expect(text(events, 'text-delta')).toBe(text(whole, 'text-delta'));
      expect(events.filter((e) => e.kind === 'notice')).toEqual([]);
    });

    test('it streams: the answer is not delivered in one piece', async () => {
      const on = chatProcess({ smoke: true, real: forbiddenReal(), recording: () => RECORDING, replay: { everyMs: 3 } });
      const { runner, events } = runnerOver(on);
      await runner.start(1, { message: 'x', sessionId: null, cwd: '/nowhere' });
      await until(() => hasExit(events));
      expect(events.filter((e) => e.kind === 'text-delta').length).toBeGreaterThan(4);
    });

    test('cancel stops the playback without signalling any real process', async () => {
      const real = forbiddenReal();
      const on = chatProcess({ smoke: true, real, recording: () => RECORDING, replay: { everyMs: 5 } });
      const { runner, events } = runnerOver(on);
      const started = await runner.start(1, { message: 'x', sessionId: null, cwd: '/nowhere' });
      if (!started.ok) throw new Error(started.error);
      await until(() => events.some((e) => e.kind === 'init'));
      expect(runner.cancel(1, started.runId)).toBe(true);
      await until(() => hasExit(events));

      expect(events.at(-1)).toEqual({ kind: 'exit', code: null, signal: 'SIGTERM', cancelled: true });
      expect(events.some((e) => e.kind === 'result')).toBe(false);
      const seen = events.length;
      await new Promise((r) => setTimeout(r, 40));
      expect(events).toHaveLength(seen); // nothing more arrives after the exit
      expect(real.signalGroup).not.toHaveBeenCalled();
      expect(runner.busy(1)).toBe(false);
    });

    test('a missing recording is an honest error, and still no claude', async () => {
      const real = forbiddenReal();
      const on = chatProcess({
        smoke: true,
        real,
        recording: () => {
          throw new Error('ENOENT: no such file, tests/fixtures/chat-stream-partial.jsonl');
        },
      });
      const { runner } = runnerOver(on);
      const started = await runner.start(1, { message: 'x', sessionId: null, cwd: '/nowhere' });
      expect(started.ok).toBe(false);
      if (!started.ok) expect(started.error).toMatch(/chat-stream-partial\.jsonl/);
      expect(real.spawn).not.toHaveBeenCalled();
    });

    test('the stand-in pids are far outside the range of real process ids', async () => {
      const on = chatProcess({ smoke: true, real: forbiddenReal(), recording: () => RECORDING, replay: { everyMs: 1 } });
      const child = on.spawn(REPLAY_CLAUDE, [], { cwd: '/nowhere', env: {} });
      expect(child.pid).toBeGreaterThan(1_000_000_000);
      on.signalGroup(child.pid!, 'SIGKILL');
    });
  });
});

describe('smokeRecordingPath: where a smoke run finds its recording', () => {
  test('in the source tree the app runs from, by default', () => {
    expect(smokeRecordingPath('/repo/desktop', {})).toBe('/repo/desktop/tests/fixtures/chat-stream-partial.jsonl');
  });

  test('the packaged app carries no test data, so its smoke run is told where the recording is', () => {
    const env = { [SMOKE_CHAT_RECORDING_ENV]: '/repo/desktop/tests/fixtures/chat-stream-partial.jsonl' };
    expect(smokeRecordingPath('/Applications/FounderOS.app/Contents/Resources/app.asar', env)).toBe(
      '/repo/desktop/tests/fixtures/chat-stream-partial.jsonl',
    );
  });

  test('only an absolute path counts: an empty or relative one falls back to the default', () => {
    const fallback = '/repo/desktop/tests/fixtures/chat-stream-partial.jsonl';
    expect(smokeRecordingPath('/repo/desktop', { [SMOKE_CHAT_RECORDING_ENV]: '' })).toBe(fallback);
    expect(smokeRecordingPath('/repo/desktop', { [SMOKE_CHAT_RECORDING_ENV]: 'tests/fixtures/x.jsonl' })).toBe(fallback);
  });
});

describe('the recording itself', () => {
  test('holds nothing private and none of the words this repo bans', () => {
    const banned = [
      /\/Users\//,
      /\/private\//,
      /\/home\/[a-z]/,
      new RegExp(['ben', 'nett|spo', 'oner'].join(''), 'i'),
      /@[a-z0-9-]+\.(com|sh|ai|net|org)/i,
      /tail[0-9a-f]{6}\.ts\.net/,
      new RegExp(['paper', 'clip'].join(''), 'i'),
      /dangerously|yolo|bypass/i,
      /sk-ant-|api[_-]?key"\s*:\s*"[^"n]/i,
      /"signature":"(?!scrubbed"|")/,
      /utilization|credential|socket|memory_paths|mcp_servers":\[[^\]]/,
    ];
    for (const re of banned) expect(RECORDING, String(re)).not.toMatch(re);
  });

  test('is one JSON object per line, from a real run with partial messages', () => {
    const lines = RECORDING.trim().split('\n').map((l) => JSON.parse(l) as { type: string });
    expect(lines.length).toBeGreaterThan(40);
    expect(lines.filter((l) => l.type === 'stream_event').length).toBeGreaterThan(20);
    expect(lines.at(-1)!.type).toBe('result');
  });
});
