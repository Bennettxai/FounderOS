import * as React from 'react';
import { RenderQueue, type PhaseState, type RenderJob, type RenderWorker } from '@/components/render-queue';
import { useLayoutTag } from '@/lib/layout-tag';
import type { Job, Run } from './api';
import { age, runLine } from './model';

/**
 * Now running and Up next (W09-23, W09-24) on the kit RenderQueue hero
 * (L-W09-4): one full-width card per running job with its 9:16 poster, kind
 * and elapsed, Stop (stating the loss), the phase line over one step bar per
 * phase, Steps, the 48 px filmstrip in colour up to the rendered frame, the
 * run's question with Approve and Decline, and Talk about this; then the Up
 * next rows with "kind · origin · ask". The machine's picture waits on
 * L-W09-3, so the card names the machine instead.
 */
export type RunningItem = {
  job: Job;
  run: Run | null;
  /** The machine running it: its name and state. */
  worker: { name: string; status: RenderWorker['status'] } | null;
  /** The run's open question, with its own Approve and Decline. */
  question?: React.ReactNode;
};

export function jobTitle(j: Pick<Job, 'edit_name' | 'kind'>) {
  return j.edit_name ?? j.kind.replace(/_/g, ' ');
}

export function phasesOf(r: Run): { label: string; state: PhaseState }[] {
  return Array.from({ length: r.phase_count }, (_, i) => ({
    label: r.steps.find((s) => s.index === i + 1)?.phase ?? (i + 1 === r.phase_index ? r.phase : `Step ${i + 1}`),
    state: i + 1 < r.phase_index ? 'done' : i + 1 === r.phase_index ? (r.outcome === 'failed' ? 'failed' : 'running') : 'pending',
  }));
}

/** What cancelling loses (the dialog says it). */
export function cancelLoss(j: Job, r: Run | null): string | undefined {
  return j.status === 'queued' ? undefined : `the work so far on ${jobTitle(j)}${r ? ` (at ${r.phase})` : ''}`;
}

/** How much of the cut has rendered, 0 to 1, or null when the run doesn't say. */
export function renderedShare(r: Run): number | null {
  if (r.pct != null) return Math.max(0, Math.min(1, r.pct));
  if (r.done != null && r.total) return Math.max(0, Math.min(1, r.done / r.total));
  return null;
}

function stepTime(started: string, finished: string | null): string | undefined {
  if (!finished) return undefined;
  const s = Math.max(0, Math.round((Date.parse(finished) - Date.parse(started)) / 1000));
  if (!Number.isFinite(s)) return undefined;
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const ORIGIN: Record<string, string> = { user: 'by hand', agent: 'from an agent', worker: 'from a machine' };

/** "kind · origin · ask" for an Up next row. */
function upNextJob(j: Job): RenderJob {
  return {
    id: j.id,
    title: jobTitle(j),
    kind: j.kind.replace(/_/g, ' '),
    origin: j.thread_id ? 'from chat' : ORIGIN[j.requested_by_kind] ?? j.requested_by_kind,
    ask: j.ask ?? undefined,
    cancelLoss: cancelLoss(j, null),
  };
}

/** One running job as the hero card's data. */
function heroJob({ job, run, question }: RunningItem): RenderJob {
  const unitLine = run && run.unit && run.done != null;
  return {
    id: job.id,
    title: jobTitle(job),
    kind: job.kind.replace(/_/g, ' '),
    elapsed: run ? (age(run.started_at) ?? undefined) : (job.status_line ?? 'Starting'),
    phases: run ? phasesOf(run) : undefined,
    phaseLine: run ? (unitLine ? runLine(run) : run.phase) : undefined,
    progress: run ? renderedShare(run) : null,
    poster: run?.segments.find((s) => s.poster_url)?.poster_url ?? undefined,
    posters: run ? run.segments.flatMap((s) => (s.poster_url ? [s.poster_url] : [])) : undefined,
    steps: run?.steps.length
      ? [...run.steps].sort((a, b) => a.index - b.index).map((s) => ({ label: s.phase, state: s.finished_at ? 'done' : run.outcome === 'failed' ? 'failed' : 'running', time: stepTime(s.started_at, s.finished_at) }))
      : undefined,
    cancelLoss: cancelLoss(job, run),
    question,
  };
}

/**
 * The kit draws both sections inside one block, so the screen tags its own
 * elements for the W16 layout record and the honesty runner (run rule 5: the
 * kit is never edited).
 */
function useRegionTag(ref: React.RefObject<HTMLElement | null>, selector: string, region: string) {
  React.useLayoutEffect(() => {
    const el = ref.current?.querySelector(selector);
    if (el && el.getAttribute('data-region') !== region) el.setAttribute('data-region', region);
  });
}

export function QueueRunning({
  items,
  idle,
  next,
  readOnly,
  onCancel,
  onTalk,
  onReorder,
  onRegisterWorker,
}: {
  items: RunningItem[];
  /** Machines with nothing on them: the hero says "Nothing is rendering." while any exist, and "No workers yet" when none do. */
  idle: { id: string; name: string; status: RenderWorker['status'] }[];
  next: Job[];
  readOnly: boolean;
  onCancel?: (jobId: string) => void | Promise<unknown>;
  onTalk?: (jobId: string) => void;
  onReorder?: (ids: string[]) => void;
  onRegisterWorker?: () => void;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  useLayoutTag(ref, 'section[aria-label="Now running"]', 'studio-queue.running');
  useLayoutTag(ref, 'section[aria-label="Up next"]', 'studio-queue.next');
  useLayoutTag(ref, '[data-slot="render-filmstrip"]', 'studio-queue.filmstrip');
  useRegionTag(ref, 'section[aria-label="Now running"]', 'studio.queue.running');
  useRegionTag(ref, 'section[aria-label="Up next"]', 'studio.queue.next');
  const workers: RenderWorker[] = [
    ...items.map((it) => ({ id: `job:${it.job.id}`, name: it.worker?.name ?? 'A worker', status: it.worker?.status ?? { label: 'Busy', tone: 'accent' as const, live: true }, job: heroJob(it) })),
    ...idle.map((w) => ({ ...w, job: null })),
  ];
  return (
    <div ref={ref} data-testid="queue-running">
      <RenderQueue
        layout="hero"
        filmstripHeight={48}
        workers={workers}
        queue={next.map(upNextJob)}
        readOnly={readOnly}
        onCancel={onCancel}
        onTalk={onTalk}
        onReorder={onReorder}
        onRegisterWorker={onRegisterWorker}
      />
    </div>
  );
}
