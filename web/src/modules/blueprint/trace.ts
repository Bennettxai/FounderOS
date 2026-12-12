/**
 * "Trace the chain" (W08-09): the timing, kept apart from the drawing so a
 * test can hold it to the millisecond. Every event is a setTimeout from the
 * start, so a fake clock runs it exactly.
 *
 * With nothing selected: fit all, wait 400 ms, then for each spine step
 * light its source, wait 180 ms, run a flare along it for 560 ms and light
 * its targets; hold 1,800 ms, then clear. Reduced motion: a static
 * highlight of the whole chain for 2 s.
 */
export const TRACE_MS = {
  afterFit: 400,
  beforeFlare: 180,
  flare: 560,
  hold: 1800,
  still: 2000,
} as const;

export type TraceStep = { from: string; to: string[] };

export type TraceEvent = {
  at: number;
  step: number;
  what: 'source' | 'flare' | 'targets' | 'clear';
};

/** The schedule for `n` steps, in ms from the start. */
export function traceSchedule(n: number): TraceEvent[] {
  const out: TraceEvent[] = [];
  const per = TRACE_MS.beforeFlare + TRACE_MS.flare;
  for (let i = 0; i < n; i++) {
    const t = TRACE_MS.afterFit + i * per;
    out.push({ at: t, step: i, what: 'source' }, { at: t + TRACE_MS.beforeFlare, step: i, what: 'flare' }, { at: t + per, step: i, what: 'targets' });
  }
  out.push({
    at: TRACE_MS.afterFit + n * per + TRACE_MS.hold,
    step: n,
    what: 'clear',
  });
  return out;
}

export type TraceHooks = {
  light: (ids: string[], step: number) => void;
  flare: (step: number, ms: number) => void;
  clear: () => void;
};

export type TraceRun = { cancel: () => void; done: Promise<void> };

/** Runs a trace; `cancel` clears it at once (Esc). */
export function runTrace(steps: TraceStep[], hooks: TraceHooks, reduced: boolean): TraceRun {
  const timers: ReturnType<typeof setTimeout>[] = [];
  let finish: () => void = () => undefined;
  const done = new Promise<void>((r) => (finish = r));
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    for (const t of timers) clearTimeout(t);
    hooks.clear();
    finish();
  };
  if (reduced) {
    hooks.light([...new Set(steps.flatMap((s) => [s.from, ...s.to]))], -1);
    timers.push(setTimeout(end, TRACE_MS.still));
  } else {
    for (const ev of traceSchedule(steps.length)) {
      timers.push(
        setTimeout(() => {
          if (ev.what === 'clear') return end();
          const s = steps[ev.step];
          if (ev.what === 'source') hooks.light([s.from], ev.step);
          else if (ev.what === 'flare') hooks.flare(ev.step, TRACE_MS.flare);
          else hooks.light(s.to, ev.step);
        }, ev.at),
      );
    }
  }
  return { cancel: end, done };
}
