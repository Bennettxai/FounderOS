import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ListOrdered, X } from 'lucide-react';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Confirmation } from '@/components/ui/confirmation';
import { Item, ItemContent, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { TickStrip } from '@/components/ui/tick-strip';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { answerRun, studioKeys, type Brief, type Job, type Run } from '../api';
import { useJobStream } from '../job-stream';
import { BRIEF_LINES, age, briefLines, runLine } from '../model';
import { messageOf } from '../states';
import { useCardAction } from './edit-cards';
import { GoneBadge, asArray, asRef, str, useCardHost, useCardRef, type CardJson } from './shared';

// ---- run ----

export function RunView({ run, job, gone }: { run: Partial<Run>; job?: Partial<Job> | null; gone?: boolean }) {
  const act = useCardAction();
  const live = !run.outcome;
  const pct = run.pct != null ? Math.round(run.pct * 100) : null;
  const elapsed = age(run.started_at);
  const jobId = run.job_id ?? job?.id ?? null;
  const name = run.label || job?.edit_name || 'The run';
  const loss = job?.status === 'queued' ? `Removes ${name} from the queue.` : `Stops ${name} at ${run.phase ?? 'its current step'}. The work so far is lost.`;
  return (
    <Card padding="sm" dimmed={gone} className="flex max-w-xl flex-col gap-3" data-testid="run-card" data-outcome={run.outcome ?? 'open'}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14px] font-medium text-g-ink">{name}</span>
        {run.outcome === 'failed' ? (
          <Badge size="xs" tone="err">
            Failed
          </Badge>
        ) : run.outcome === 'done' ? (
          <Badge size="xs" tone="ok">
            Done
          </Badge>
        ) : run.outcome === 'cancelled' ? (
          <Badge size="xs">Cancelled</Badge>
        ) : (
          <Badge size="xs" tone="accent" live>
            Running
          </Badge>
        )}
        {gone ? <GoneBadge /> : null}
      </div>
      {run.phase ? (
        <span className="text-cap text-g-muted" data-testid="run-line">
          {runLine({ phase: run.phase, phase_index: run.phase_index ?? 1, phase_count: run.phase_count ?? 1, unit: run.unit ?? null, done: run.done ?? null, total: run.total ?? null, pct: run.pct ?? null, eta_s: run.eta_s ?? null })}
        </span>
      ) : null}
      {run.phase_count ? (
        <TickStrip
          label="Phases"
          height={10}
          runs={Array.from({ length: run.phase_count }, (_, i) => (i + 1 < (run.phase_index ?? 1) ? 'ok' : i + 1 === run.phase_index ? (run.outcome === 'failed' ? 'failed' : live ? 'running' : 'ok') : 'missing'))}
          titles={Array.from({ length: run.phase_count }, (_, i) => `Phase ${i + 1} of ${run.phase_count}`)}
        />
      ) : null}
      {live ? <Progress value={pct} live size="sm" aria-label={`Progress of ${name}`} /> : null}
      {run.message ? <Muted>{run.message}</Muted> : null}
      {run.error ? <span className="text-cap text-g-err">{run.error}</span> : null}
      <Muted className="tabular-nums">{elapsed ? `Started ${elapsed === 'just now' ? 'just now' : `${elapsed} ago`}` : ''}</Muted>
      {!gone ? (
        <div className="flex flex-wrap gap-1">
          {live && jobId ? (
            <AlertDialog tone="danger">
              <AlertDialogTrigger render={<Button size="sm" variant="ghost" data-testid="run-cancel" />}>
                <X /> Cancel request
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Cancel this request?</AlertDialogTitle>
                  <AlertDialogDescription>{loss}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep it</AlertDialogCancel>
                  <AlertDialogAction onAction={() => act('studio_cancel_request', { request: jobId }, 'Cancel requested')}>Cancel request</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
          <Button size="sm" variant="ghost" render={<Link to="/studio/queue" />}>
            <ListOrdered /> Open in Queue
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

export function RunCard({ card }: { card: CardJson }) {
  const ref = asRef(card.ref);
  const job = (card.job ?? null) as Partial<Job> | null;
  const { data, gone } = useCardRef<Run>(ref?.kind === 'run' ? ref : null, card.snapshot as Run | null);
  const live = useJobStream(data?.job_id ?? job?.id ?? null, data);
  const run = live ?? data ?? ({ label: job?.edit_name ?? 'The request', phase: job?.status_line ?? job?.status ?? '' } as Partial<Run>);
  return <RunView run={run} job={job} gone={gone} />;
}

export function RunsCard({ card }: { card: CardJson }) {
  const runs = asArray<CardJson>(card.runs);
  if (!runs.length) return <Muted>Nothing is rendering.</Muted>;
  return (
    <div className="flex flex-col gap-2" data-testid="runs-card">
      {runs.map((r, i) => (
        <RunCard key={str(asRef(r.ref)?.id) || i} card={{ ...r, kind: 'run' }} />
      ))}
    </div>
  );
}

// ---- question ----

export function QuestionCard({ card }: { card: CardJson }) {
  const ref = asRef(card.ref);
  const { data } = useCardRef<Run>(ref, null);
  const qc = useQueryClient();
  const question = data?.question ?? str(card.question);
  const answer = data?.answer ?? null;
  if (!ref) return null;
  return (
    <div data-testid="question-card">
      <Confirmation
        title={question || 'The run has a question'}
        description="The run waits for your answer."
        status={answer === 'approved' ? 'approved' : answer === 'declined' ? 'denied' : data?.outcome ? 'expired' : 'pending'}
        approveLabel="Approve"
        denyLabel="Decline"
        outcome={{ approved: 'Approved: the run goes on', denied: 'Declined', expired: 'The run finished first' }}
        onApprove={async () => {
          try {
            await answerRun(ref.id, 'approved');
          } catch (e) {
            toast({ title: messageOf(e), tone: 'err' });
            throw e;
          } finally {
            void qc.invalidateQueries({ queryKey: studioKeys.all });
          }
        }}
        onDeny={async () => {
          try {
            await answerRun(ref.id, 'declined');
          } finally {
            void qc.invalidateQueries({ queryKey: studioKeys.all });
          }
        }}
      />
    </div>
  );
}

// ---- brief ----

type BriefItem = { ref: { kind: string; id: string }; snapshot: Record<string, unknown> | null };

function itemName(it: BriefItem): string {
  const s = it.snapshot ?? {};
  return str(s.name) || str(s.label) || str(s.title) || str(s.question) || str(s.day) || it.ref.kind;
}

/** The Needs-you lines (§3.7): a count plus up to 6 chips per line; zero lines are absent. */
export function BriefLines({ brief, compact, onItem }: { brief: Brief; compact?: boolean; onItem?: (it: BriefItem) => void }) {
  const lines = briefLines(brief.lines);
  if (!lines.length) {
    return (
      <p className="m-0 text-[14px] text-g-ink" data-testid="brief-empty">
        Nothing needs you right now
      </p>
    );
  }
  return (
    <ItemGroup data-testid="brief" divided>
      {lines.map((l) => (
        <Item key={l.key} size="sm" data-testid={`brief-line-${l.key}`}>
          <ItemContent className="min-w-0">
            <ItemTitle>
              {BRIEF_LINES[l.key] ?? l.key} · {l.count}
            </ItemTitle>
            {!compact && l.items.length ? (
              <ScrollArea className="w-full">
                <div className="flex gap-1.5 pb-1">
                  {(l.items as BriefItem[]).slice(0, 6).map((it) => (
                    <Chip key={`${it.ref.kind}:${it.ref.id}`} size="compact" pressed={false} onPressedChange={() => onItem?.(it)} data-testid="brief-chip">
                      {itemName(it)}
                    </Chip>
                  ))}
                </div>
              </ScrollArea>
            ) : null}
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  );
}

export function BriefCard({ card }: { card: CardJson }) {
  const brief = (card.brief ?? { lines: [], computed_at: '' }) as Brief;
  const host = useCardHost();
  return (
    <Card padding="sm" data-testid="brief-card">
      <BriefLines
        brief={brief}
        onItem={(it) => {
          if (it.ref.kind === 'edit') host.pin?.({ kind: 'edit', id: it.ref.id });
        }}
      />
    </Card>
  );
}
