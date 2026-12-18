/** Pure helpers for `npm run smoke` (src/main/smoke.ts runs the steps). */
import path from 'node:path';

export const SMOKE_STEP_NAMES = ['build', 'terminal', 'apps'] as const;
export type SmokeStepName = (typeof SMOKE_STEP_NAMES)[number];

export type SmokeStep = {
  name: SmokeStepName;
  ok: boolean;
  ms: number;
  detail: string;
  png: string | null;
  error: string | null;
};

export type SmokeSummary = {
  ok: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  baseUrl: string;
  versions: Record<string, string>;
  steps: SmokeStep[];
};

/** `--smoke=<dir>` (relative to cwd) or a bare `--smoke` (./smoke-out). */
export function parseSmokeDir(argv: readonly string[], cwd: string): string | null {
  for (const arg of argv) {
    if (arg === '--smoke') return path.resolve(cwd, 'smoke-out');
    if (arg.startsWith('--smoke=')) {
      const dir = arg.slice('--smoke='.length).trim();
      return dir ? path.resolve(cwd, dir) : null;
    }
  }
  return null;
}

// CSI, OSC (BEL or ST terminated), DCS/SOS/PM/APC strings, charset picks, and
// the remaining two-byte escapes.
const ANSI =
  // eslint-disable-next-line no-control-regex
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[()][0-9A-Za-z]|\x1b[@-Z\\-_=>]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/** True when `line` was printed on a line of its own (not just typed as part of a command). */
export function hasOutputLine(text: string, line: string): boolean {
  return stripAnsi(text)
    .split(/\r?\n|\r/)
    .some((l) => l.trim() === line);
}

export function summarizeSmoke(
  steps: SmokeStep[],
  meta: { startedAt: number; finishedAt: number; baseUrl: string; versions: Record<string, string> },
): SmokeSummary {
  const ok = SMOKE_STEP_NAMES.every((name) => steps.some((s) => s.name === name)) && steps.every((s) => s.ok);
  return {
    ok,
    startedAt: new Date(meta.startedAt).toISOString(),
    finishedAt: new Date(meta.finishedAt).toISOString(),
    durationMs: meta.finishedAt - meta.startedAt,
    baseUrl: meta.baseUrl,
    versions: meta.versions,
    steps,
  };
}
