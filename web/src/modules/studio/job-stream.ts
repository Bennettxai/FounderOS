import * as React from 'react';
import { sse } from '@/api/stream';
import type { Run } from './api';

/**
 * The job stream (§5.5): GET /studio/jobs/:id/stream sends a `snapshot` (the
 * current run), then status, step, progress, segments, question, answer and
 * outcome. mergeRunEvent is the pure merge (unit tested); useJobStream holds
 * the run and renders at most 4 times a second (§3.10 run card).
 */
export const JOB_EVENTS = ['snapshot', 'status', 'step', 'progress', 'segments', 'question', 'answer', 'outcome'] as const;

export type LiveRun = Partial<Run> & { status?: string; waiting_reason?: string | null; hold?: string | null };
type Obj = Record<string, unknown>;

export function mergeRunEvent(run: LiveRun, event: string, data: unknown): LiveRun {
  const d = (data ?? {}) as Obj;
  switch (event) {
    case 'snapshot':
      return { ...run, ...(d as LiveRun) };
    case 'status':
      return { ...run, status: d.status as string, hold: (d.hold as string | null) ?? null, waiting_reason: (d.waiting_reason as string | null) ?? null };
    case 'step':
      return { ...run, phase: d.phase as string, phase_index: d.phase_index as number, phase_count: d.phase_count as number, done: null, total: null, pct: null, eta_s: null, unit: null };
    case 'progress':
      return {
        ...run,
        phase: (d.phase as string) ?? run.phase,
        unit: (d.unit as string | null) ?? null,
        done: (d.done as number | null) ?? null,
        total: (d.total as number | null) ?? null,
        pct: (d.pct as number | null) ?? null,
        eta_s: (d.eta_s as number | null) ?? null,
        message: (d.message as string) ?? run.message,
      };
    case 'segments':
      return { ...run, segments: ((d.posters as { url: string; frames: number }[]) ?? []).map((p) => ({ poster_url: p.url, frames: p.frames })) };
    case 'question':
      return { ...run, question: (d.text as string) ?? null, answer: null };
    case 'answer':
      return { ...run, answer: (d.answer as string) ?? null, answered_by: (d.by as string) ?? null };
    case 'outcome':
      return { ...run, outcome: (d.outcome as string) ?? null, error: (d.error as string | null) ?? null };
    default:
      return run;
  }
}

/** Coalesce updates so a burst renders at most `perSecond` times (default 4). */
export function throttle<T>(push: (v: T) => void, perSecond = 4, now: () => number = Date.now) {
  const gap = 1000 / perSecond;
  let last = -Infinity;
  let pending: { v: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (!pending) return;
    last = now();
    const v = pending.v;
    pending = null;
    push(v);
  };
  return {
    next(v: T) {
      pending = { v };
      const wait = last + gap - now();
      if (wait <= 0) flush();
      else if (!timer) timer = setTimeout(flush, wait);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}

/** Follow one job's run live while it is open; null jobId or a finished run opens nothing. */
export function useJobStream(jobId: string | null | undefined, initial: LiveRun | null, opts: { EventSource?: typeof EventSource } = {}): LiveRun | null {
  const [run, setRun] = React.useState<LiveRun | null>(initial);
  const finished = !!initial?.outcome;
  React.useEffect(() => {
    if (!jobId || finished) return;
    let acc: LiveRun = initial ?? {};
    const t = throttle<LiveRun>((v) => setRun(v), 4);
    const handle = sse(
      `/api/v1/fos/studio/jobs/${encodeURIComponent(jobId)}/stream`,
      (m) => {
        let data: unknown;
        try {
          data = JSON.parse(m.data);
        } catch {
          return;
        }
        acc = mergeRunEvent(acc, m.event, data);
        // Steps and outcomes always pass at once; progress is throttled.
        if (m.event === 'progress' || m.event === 'segments') t.next(acc);
        else {
          t.cancel();
          setRun(acc);
        }
        if (m.event === 'outcome') handle.close();
      },
      { events: JOB_EVENTS, ...(opts.EventSource ? { EventSource: opts.EventSource } : {}) },
    );
    return () => {
      t.cancel();
      handle.close();
    };
    // Re-open only for a new job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, finished]);
  // The card's live data (refetched on studio events) can learn the outcome
  // before the stream delivers it; that closes the stream, so the finished
  // run wins over the stream's last state.
  return finished ? initial : run;
}
