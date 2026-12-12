'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, MessageSquare, Server, Square, X } from 'lucide-react';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { TimelineStrip, type TimelineTone } from '@/components/ui/timeline-strip';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { cn } from '@/lib/utils';

/**
 * Render queue block (SPEC §15.2, FounderOS M02 §3.13): what each worker is
 * rendering now (phases, a filmstrip filled to the rendered frame, numbers)
 * and what's up next (reorder, cancel). Everything comes in as props.
 */
export type PhaseState = 'done' | 'running' | 'pending' | 'failed';
export type RenderJob = {
  id: string;
  title: string;
  kind: string;
  phases?: { label: string; state: PhaseState }[];
  /** 0–1, or null when unknown. */
  progress?: number | null;
  /** One poster URL per segment of the edit. */
  posters?: string[];
  elapsed?: string;
  eta?: string;
  /** What cancelling loses, e.g. "12 minutes of rendering". */
  cancelLoss?: string;
  /** Hero: the job's own 9:16 poster. */
  poster?: string;
  /** Hero: the live phase line, e.g. "Render 20% · 120 / 600 frames". */
  phaseLine?: string;
  /** Hero: the step history under the Steps disclosure. */
  steps?: { label: string; state: PhaseState; time?: string }[];
  /** Up next: where it came from and what was asked, for the "kind · origin · ask" line. */
  origin?: string;
  ask?: string;
  /** Hero: a question the run is waiting on (with its own Approve and Decline), shown inside the card. */
  question?: React.ReactNode;
};
export type RenderWorker = {
  id: string;
  name: string;
  status: { label: string; tone: 'ok' | 'accent' | 'warn' | 'err' | 'neutral'; live?: boolean };
  job?: RenderJob | null;
  /** Hero: the machine's picture beside the title. */
  picture?: React.ReactNode;
};

export type RenderQueueProps = {
  workers: RenderWorker[];
  queue: RenderJob[];
  onReorder?: (ids: string[]) => void;
  onCancel?: (jobId: string) => void | Promise<unknown>;
  onTalk?: (jobId: string) => void;
  onRegisterWorker?: () => void;
  /** Read-only for members (no reorder or cancel). */
  readOnly?: boolean;
  /** Workers and queue are still loading (never shown as "No workers yet"). */
  loading?: boolean;
  /** The queue failed to load. */
  error?: string | null;
  onRetry?: () => void;
  /**
   * `hero` (L-W09-4): one full-width card per running job, with a tall poster, the machine's picture, one segment per
   * phase with "Step k of n", a Steps disclosure, the filmstrip and a question slot. `grid` is the compact two-up view.
   */
  layout?: 'grid' | 'hero';
  /** Filmstrip height in px. */
  filmstripHeight?: number;
  className?: string;
};

const PHASE_TONE: Record<PhaseState, TimelineTone> = { done: 'ok', running: 'warn', pending: 'muted', failed: 'err' };

function Filmstrip({ posters, progress, height }: { posters: string[]; progress: number | null | undefined; height?: number }) {
  const filled = progress == null ? 0 : progress * posters.length;
  return (
    <div data-slot="render-filmstrip" className="flex gap-1 overflow-hidden" style={height ? { height } : undefined} aria-hidden>
      {posters.map((src, i) => {
        const fill = Math.max(0, Math.min(1, filled - i));
        return (
          <div key={i} className={cn('relative flex-none overflow-hidden rounded-[6px] shadow-[var(--g-shadow-sm)]', !height && 'w-9')} style={height ? { width: (height * 9) / 16 } : undefined}>
            <AspectRatio ratio={9 / 16}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt="" className={cn('transition-[filter] duration-[var(--dur-overlay)]', fill < 1 && 'grayscale-[.8] brightness-[.55]')} />
            </AspectRatio>
            {fill > 0 && fill < 1 ? <span className="absolute inset-x-0 bottom-0 h-0.5 bg-g-warn" style={{ width: `${fill * 100}%` }} /> : null}
          </div>
        );
      })}
    </div>
  );
}

function CancelButton({ job, onCancel, stop }: { job: RenderJob; onCancel: (id: string) => void | Promise<unknown>; stop?: boolean }) {
  return (
    <AlertDialog tone="danger">
      <AlertDialogTrigger render={<Button size="sm" variant="ghost" />}>
        {stop ? <Square className="size-3.5" /> : <X className="size-3.5" />} {stop ? 'Stop' : 'Cancel'}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel “{job.title}”?</AlertDialogTitle>
          <AlertDialogDescription>{job.cancelLoss ? `You lose ${job.cancelLoss}.` : 'The render stops and its partial output is discarded.'}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep rendering</AlertDialogCancel>
          <AlertDialogAction onAction={() => onCancel(job.id)}>Cancel render</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const STEP_FILL: Record<PhaseState, string> = {
  done: 'bg-g-ok',
  running: 'bg-g-warn shadow-[0_0_8px_color-mix(in_srgb,var(--g-warn)_50%,transparent)]',
  pending: '',
  failed: 'bg-g-err',
};

/** One segment per phase: done, running (lit), pending (the bare track), failed. */
function StepBar({ phases, label }: { phases: { label: string; state: PhaseState }[]; label: string }) {
  const k = phases.findIndex((p) => p.state === 'running' || p.state === 'failed');
  const at = k >= 0 ? k + 1 : phases.every((p) => p.state === 'done') ? phases.length : phases.filter((p) => p.state === 'done').length + 1;
  return (
    <div className="flex flex-col gap-1.5">
      <div role="img" aria-label={`${label}: step ${at} of ${phases.length}, ${phases[at - 1]?.label ?? ''}`} data-slot="render-steps" className="flex gap-[3px]">
        {phases.map((p) => (
          <span key={p.label} data-state={p.state} className={cn('glass-track h-1.5 flex-1 rounded-pill', STEP_FILL[p.state])} />
        ))}
      </div>
    </div>
  );
}

function HeroJob({ w, job, onCancel, onTalk, readOnly, filmstripHeight }: { w: RenderWorker; job: RenderJob; onCancel?: RenderQueueProps['onCancel']; onTalk?: RenderQueueProps['onTalk']; readOnly?: boolean; filmstripHeight: number }) {
  const phases = job.phases ?? [];
  const k = phases.findIndex((p) => p.state === 'running' || p.state === 'failed');
  const step = k >= 0 ? k + 1 : phases.filter((p) => p.state === 'done').length;
  const [open, setOpen] = React.useState(false);
  return (
    <Card data-slot="render-hero" padding="md" className="flex gap-5">
      <div data-slot="render-poster" className="w-[132px] flex-none self-start overflow-hidden rounded-nested shadow-[var(--g-shadow-sm)]">
        <AspectRatio ratio={9 / 16}>
          {job.poster ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={job.poster} alt="" className="size-full object-cover" />
          ) : (
            <span className="glass-well block size-full" />
          )}
        </AspectRatio>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="m-0 truncate text-card-title font-medium text-g-ink">{job.title}</h3>
              {w.picture ? (
                <span data-slot="device-picture" title={w.name} className="flex h-6 w-8 flex-none items-center justify-center [&_img]:max-h-full [&_img]:max-w-full [&_svg]:max-h-full">
                  {w.picture}
                </span>
              ) : null}
            </div>
            <p className="m-0 text-cap tabular-nums text-g-muted">
              {job.kind}
              {job.elapsed ? ` · ${job.elapsed}` : ''}
              {w.picture ? null : ` · ${w.name}`}
            </p>
          </div>
          {onCancel && !readOnly ? <CancelButton job={job} onCancel={onCancel} stop /> : null}
        </div>
        {phases.length ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap justify-between gap-2 text-faint tabular-nums text-g-muted">
              <span className="text-g-ink">{job.phaseLine ?? phases[Math.max(0, step - 1)]?.label}</span>
              <span>
                Step {Math.max(1, step)} of {phases.length}
              </span>
            </div>
            <StepBar phases={phases} label={`Phases of ${job.title}`} />
          </div>
        ) : null}
        {job.steps?.length ? (
          <div className="flex flex-col gap-1">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="inline-flex w-fit items-center gap-1 rounded-pill text-cap text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus"
            >
              Steps <ChevronDown aria-hidden className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
            </button>
            {open ? (
              <ol data-slot="render-step-history" className="m-0 flex list-none flex-col gap-1 p-0 text-faint">
                {job.steps.map((s, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <span aria-hidden className={cn('size-1.5 rounded-full', s.state === 'pending' ? 'bg-g-dim' : STEP_FILL[s.state])} />
                    <span className={cn('min-w-0 flex-1 truncate', s.state === 'running' ? 'text-g-ink' : 'text-g-muted')}>{s.label}</span>
                    {s.time ? <span className="tabular-nums text-g-muted">{s.time}</span> : null}
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        ) : null}
        {job.posters?.length ? <Filmstrip posters={job.posters} progress={job.progress} height={filmstripHeight} /> : null}
        {job.question ? <div data-slot="render-question">{job.question}</div> : null}
        {onTalk ? (
          <Button size="sm" variant="ghost" className="self-start" onClick={() => onTalk(job.id)}>
            <MessageSquare className="size-3.5" /> Talk about this
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

export function RenderQueue({ workers, queue, onReorder, onCancel, onTalk, onRegisterWorker, readOnly, loading, error, onRetry, layout = 'grid', filmstripHeight = 48, className }: RenderQueueProps) {
  const [dragging, setDragging] = React.useState<string | null>(null);
  const move = (id: string, delta: number) => {
    const ids = queue.map((j) => j.id);
    const i = ids.indexOf(id);
    const j = i + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    onReorder?.(ids);
  };
  if (loading || error) {
    return (
      <div data-slot="render-queue" className={cn('flex flex-col gap-6', className)} aria-busy={loading || undefined}>
        <Card padding="md">
          {error ? (
            <ErrorLine action={onRetry ? <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button> : undefined}>{error}</ErrorLine>
          ) : (
            <div className="flex flex-col gap-3">
              <span role="status" className="text-cap text-g-muted">
                Loading the render queue
              </span>
              <Progress value={null} size="sm" label="Loading the render queue" />
            </div>
          )}
        </Card>
      </div>
    );
  }
  return (
    <div data-slot="render-queue" className={cn('flex flex-col gap-6', className)}>
      <section aria-label="Now running" className="flex flex-col gap-3">
        <h2 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">Now running</h2>
        {workers.length && layout === 'hero' ? (
          <div className="flex flex-col gap-4">
            {workers.map((w) =>
              w.job ? (
                <HeroJob key={w.id} w={w} job={w.job} onCancel={onCancel} onTalk={onTalk} readOnly={readOnly} filmstripHeight={filmstripHeight} />
              ) : null,
            )}
            {workers.every((w) => !w.job) ? <p className="m-0 text-cap text-g-muted">Nothing is rendering.</p> : null}
          </div>
        ) : workers.length ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {workers.map((w) => (
              <Card key={w.id} padding="md" className="flex flex-col gap-4">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Server className="size-4 text-g-muted" /> {w.name}
                  </CardTitle>
                  <CardDescription>{w.job ? `${w.job.title} · ${w.job.kind}` : 'Idle'}</CardDescription>
                  <CardAction>
                    <Badge size="xs" tone={w.status.tone} live={w.status.live}>
                      {w.status.label}
                    </Badge>
                  </CardAction>
                </CardHeader>
                {w.job ? (
                  <CardContent className="flex flex-col gap-3 pt-0">
                    {w.job.phases?.length ? (
                      <div className="flex flex-col gap-1.5">
                        <TimelineStrip
                          label={`Phases of ${w.job.title}`}
                          duration={w.job.phases.length}
                          segments={w.job.phases.map((p, i) => ({ start: i, end: i + 1, tone: PHASE_TONE[p.state], label: `${p.label}: ${p.state}`, live: p.state === 'running' }))}
                        />
                        <div className="flex justify-between text-faint text-g-muted">
                          {w.job.phases.map((p) => (
                            <span key={p.label} className={cn(p.state === 'running' && 'text-g-ink')}>
                              {p.label}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {w.job.posters?.length ? <Filmstrip posters={w.job.posters} progress={w.job.progress} /> : null}
                    <Progress value={w.job.progress == null ? null : Math.round(w.job.progress * 100)} live size="sm" aria-label={`Progress of ${w.job.title}`} />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-faint tabular-nums text-g-muted">
                      <span>
                        {w.job.progress != null ? `${Math.round(w.job.progress * 100)} %` : 'Working'}
                        {w.job.elapsed ? ` · ${w.job.elapsed} elapsed` : ''}
                        {w.job.eta ? ` · about ${w.job.eta} left` : ''}
                      </span>
                      <span className="flex gap-1">
                        {onTalk ? (
                          <Button size="sm" variant="ghost" onClick={() => onTalk(w.job!.id)}>
                            <MessageSquare className="size-3.5" /> Talk about this
                          </Button>
                        ) : null}
                        {onCancel && !readOnly ? <CancelButton job={w.job} onCancel={onCancel} /> : null}
                      </span>
                    </div>
                  </CardContent>
                ) : null}
              </Card>
            ))}
          </div>
        ) : (
          <Card padding="sm">
            <Empty kind="unconfigured">
              <EmptyHeader>
                <EmptyMedia>
                  <Server />
                </EmptyMedia>
                <EmptyTitle>No workers yet</EmptyTitle>
                <EmptyDescription>Register a Mac or start a cloud computer to render.</EmptyDescription>
              </EmptyHeader>
              {onRegisterWorker ? (
                <EmptyContent>
                  <Button size="sm" variant="primary" onClick={onRegisterWorker}>
                    Register a worker
                  </Button>
                </EmptyContent>
              ) : null}
            </Empty>
          </Card>
        )}
      </section>
      <section aria-label="Up next" className="flex flex-col gap-3">
        <h2 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">Up next · {queue.length}</h2>
        {queue.length ? (
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {queue.map((j, i) => (
              <li
                key={j.id}
                draggable={!readOnly && Boolean(onReorder)}
                onDragStart={(e) => {
                  // Firefox only starts a drag when it carries data
                  e.dataTransfer.setData('text/plain', j.id);
                  e.dataTransfer.effectAllowed = 'move';
                  setDragging(j.id);
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(e) => {
                  if (dragging) e.preventDefault();
                }}
                onDrop={(e) => {
                  if (!dragging) return;
                  e.preventDefault();
                  if (dragging === j.id) return;
                  const ids = queue.map((x) => x.id).filter((x) => x !== dragging);
                  ids.splice(i, 0, dragging);
                  onReorder?.(ids);
                }}
                className={cn('glass-face glass-raised flex items-center gap-3 rounded-nested px-3 py-2.5 text-[13px]', dragging === j.id && 'glass-dimmed')}
              >
                {!readOnly && onReorder ? <GripVertical aria-hidden className="size-4 flex-none cursor-grab text-g-muted" /> : null}
                <span className="w-5 flex-none text-faint tabular-nums text-g-muted">{i + 1}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-g-ink">{j.title}</span>
                  <span className="truncate text-faint text-g-muted">{[j.kind, j.origin, j.ask].filter(Boolean).join(' · ')}</span>
                </span>
                {!readOnly && onReorder ? (
                  <span className="flex gap-0.5">
                    <Button size="icon-sm" variant="ghost" aria-label={`Move ${j.title} up`} disabled={i === 0} onClick={() => move(j.id, -1)}>
                      <ArrowUp />
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Move ${j.title} down`} disabled={i === queue.length - 1} onClick={() => move(j.id, 1)}>
                      <ArrowDown />
                    </Button>
                  </span>
                ) : null}
                {onCancel && !readOnly ? <CancelButton job={j} onCancel={onCancel} /> : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="m-0 text-cap text-g-muted">Nothing waiting.</p>
        )}
      </section>
    </div>
  );
}
