/**
 * A stand-in for the claude process: plays a recorded `claude -p
 * --output-format stream-json --verbose --include-partial-messages` run back
 * on a child-shaped object's stdout, a few hundred characters every few
 * milliseconds (so lines arrive cut in half, as they do from a real pipe).
 * Nothing is spawned. `npm run smoke` uses it to exercise the whole chat,
 * from ChatRunner to the rendered Markdown, without starting claude.
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildLike, SpawnChild } from './runner';

export type ReplayOptions = {
  /** Characters per stdout write. */
  chunkChars?: number;
  /** Milliseconds between writes. */
  everyMs?: number;
};

// A playback has no process, but ChatRunner cancels by pid. These stand-in ids
// only ever reach this module's signalGroup, and are far above any real pid in
// case one ever went anywhere else.
const FIRST_PID = 2_000_000_000;

type Playback = { stop(signal: NodeJS.Signals): void };

export function createChatReplay(
  recording: () => string,
  opts: ReplayOptions = {},
): { spawn: SpawnChild; signalGroup(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void } {
  const chunkChars = Math.max(1, opts.chunkChars ?? 700);
  const everyMs = opts.everyMs ?? 45;
  const playing = new Map<number, Playback>();
  let nextPid = FIRST_PID;

  const spawn: SpawnChild = () => {
    const text = recording(); // a missing recording throws here, and the runner reports it
    const pid = nextPid++;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stdin = new PassThrough().resume();
    const child = Object.assign(new EventEmitter(), { pid, stdin, stdout, stderr }) as EventEmitter & ChildLike;

    let at = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const end = (code: number | null, signal: NodeJS.Signals | null) => {
      if (!playing.delete(pid)) return;
      if (timer !== null) clearTimeout(timer);
      stdout.end();
      stderr.end();
      // 'close' comes after the streams have drained, as it does for a real child.
      setImmediate(() => child.emit('close', code, signal));
    };
    const step = () => {
      if (at >= text.length) {
        end(0, null);
        return;
      }
      stdout.write(text.slice(at, at + chunkChars));
      at += chunkChars;
      timer = setTimeout(step, everyMs);
    };
    playing.set(pid, { stop: (signal) => end(null, signal) });
    timer = setTimeout(step, everyMs);
    return child;
  };

  return {
    spawn,
    signalGroup(pid, signal) {
      playing.get(pid)?.stop(signal);
    },
  };
}
