/**
 * What the BUILD chat runs on. Normally the real `claude` CLI: found on the
 * login shell's PATH, spawned as its own process group, cancelled by signal.
 * In a smoke run it is a recording instead (replay.ts): nothing is looked up
 * on PATH, nothing is spawned and no process is signalled, so `npm run smoke`
 * can drive the chat end to end and still never start claude. main.ts builds
 * its ChatRunner from whichever this returns; tests/chat-wiring.test.ts proves
 * the smoke side cannot reach the real one.
 */
import path from 'node:path';
import { createChatReplay, type ReplayOptions } from './replay';
import type { SpawnChild } from './runner';

export type ChatProcess = {
  spawn: SpawnChild;
  /** Where claude is, for the runner and for the panel. */
  locate(): Promise<{ path: string | null; searched: string[] }>;
  signalGroup(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
};

/** Names the recording for a smoke run of the packaged app, which carries no test data. */
export const SMOKE_CHAT_RECORDING_ENV = 'FOUNDEROS_SMOKE_CHAT_RECORDING';

/**
 * Where a smoke run's recording is: in the source tree the app runs from, or
 * wherever the environment says (an absolute path; `npm run smoke:packaged`
 * points the packaged app back at the source tree's copy). Only a smoke run
 * reads it.
 */
export function smokeRecordingPath(appPath: string, env: Record<string, string | undefined>): string {
  const named = env[SMOKE_CHAT_RECORDING_ENV];
  if (named && path.isAbsolute(named)) return named;
  return path.join(appPath, 'tests', 'fixtures', 'chat-stream-partial.jsonl');
}

/** Shown where the path of claude would be. Not a path: nothing runs. */
export const REPLAY_CLAUDE = 'recorded run (smoke)';

export function chatProcess(opts: {
  smoke: boolean;
  real: ChatProcess;
  /** The recorded stream-json run, read when a message is sent. */
  recording: () => string;
  replay?: ReplayOptions;
}): ChatProcess {
  if (!opts.smoke) return opts.real;
  const replay = createChatReplay(opts.recording, opts.replay);
  return {
    spawn: replay.spawn,
    locate: async () => ({ path: REPLAY_CLAUDE, searched: [] }),
    signalGroup: replay.signalGroup,
  };
}
