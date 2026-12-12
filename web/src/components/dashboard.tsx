'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ArrowUpRight, Compass } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorLine } from '@/components/ui/error-line';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { HeroCard } from '@/components/ui/hero-card';
import { Stat } from '@/components/ui/stat';
import { BigNumber } from '@/components/ui/big-number';
import { DotNumber } from '@/components/ui/dot-number';
import { RingGauge } from '@/components/ui/ring-gauge';
import { ShareBar, type ShareSegment } from '@/components/ui/share-bar';

/**
 * Dashboard block (SPEC §15.2.2, FounderOS M01 Home owner view). Every
 * section carries its own state: a failing source degrades only its card.
 * An omitted section is not rendered (role or module switched off).
 */
export type SectionState = 'loading' | 'error' | 'timeout' | 'ready' | 'empty' | 'not_configured';
export type Section<T> = {
  state: SectionState;
  data?: T;
  error?: string;
  onRetry?: () => void;
  /** `not_configured`: where to set the source up (M01: `setupHrefFor(slug)`). */
  setupHref?: string;
  /** `not_configured`: what is missing, e.g. "No cloud key and no registered Mac." */
  setupMessage?: React.ReactNode;
};

export type NeedsYouRow = { id: string; title: string; owner: string; age: string; kind: 'approval' | 'blocked' | 'machine'; priority?: 'high' | 'normal'; estimate?: string | null; href?: string };
export type DoneRow = { id: string; title: string; kind: string; status: 'ok' | 'failed'; href?: string };
export type ComputerRow = { id: string; name: string; kind: string; size?: string; rate: string | null; runningFor: string; assignee?: string };
export type OutputRow = { id: string; title: string; module: string; status: string; age: string; thumb?: string | null; href?: string };
export type QuickAction = { id: string; label: string; href: string; icon?: React.ReactNode; disabledReason?: string; setupHref?: string };
export type SpendData = {
  total: string | null;
  /** Events with no price yet: shown as a count, never added as 0. */
  unpriced: number;
  delta?: React.ReactNode;
  budget?: { used: number; cap: number; alert: number; format?: (v: number) => string; state: 'Under' | 'Alert' | 'Over' | 'Hard stop' } | null;
  byKind: ShareSegment[];
  credits?: { value: string | null; source: string; state?: 'ready' | 'error' | 'unconfigured'; setupHref?: string } | null;
};

export type DashboardProps = {
  greeting: string;
  /** Clauses from ready sections only, e.g. ["3 need you", "2 computers running"]. */
  status?: string[];
  needsYou?: Section<NeedsYouRow[]> & { onApprove?: (id: string) => void | Promise<void>; onReject?: (id: string, reason: string) => void | Promise<void> };
  doneToday?: Section<{ rows: DoneRow[]; caption: string; failed: number }>;
  spend?: Section<SpendData> & { href?: string };
  computers?: Section<{ rows: ComputerRow[]; perHour: string | null; withoutRate: number }> & { createHref?: string };
  outputs?: Section<OutputRow[]> & { startHref?: string };
  quickActions?: readonly QuickAction[];
  /** The app's team map canvas (graph engine), rendered in its card. */
  teamMap?: React.ReactNode;
  /** The first-run checklist (from the first-run block). */
  checklist?: React.ReactNode;
  onTour?: () => void;
  className?: string;
};

function SectionCard({ title, description, action, section, skeleton, className, children }: { title: string; description?: React.ReactNode; action?: React.ReactNode; section: Section<unknown>; skeleton?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <Card className={cn('flex flex-col gap-3', className)} aria-busy={section.state === 'loading' || undefined}>
      <CardHeader className="p-0">
        <CardTitle>{title}</CardTitle>
        {description && section.state === 'ready' ? <CardDescription>{description}</CardDescription> : null}
        {action ? <CardAction>{action}</CardAction> : null}
      </CardHeader>
      {section.state === 'loading' ? (
        (skeleton ?? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        ))
      ) : section.state === 'error' || section.state === 'timeout' ? (
        <ErrorLine action={section.onRetry ? <Button size="sm" variant="ghost" onClick={section.onRetry}>Retry</Button> : undefined}>
          {section.state === 'timeout' ? 'Took too long.' : (section.error ?? 'Could not load this section.')}
        </ErrorLine>
      ) : section.state === 'not_configured' ? (
        <NotConfigured href={section.setupHref} message={section.setupMessage} what={title} />
      ) : (
        children
      )}
    </Card>
  );
}

/** House rule: a Not configured badge and a Set up link, never a number. */
function NotConfigured({ href, message, what }: { href?: string; message?: React.ReactNode; what: string }) {
  return (
    <Empty kind="unconfigured" inline>
      <EmptyHeader>
        <Badge variant="outline" size="sm">
          Not configured
        </Badge>
        {message ? <EmptyDescription>{message}</EmptyDescription> : null}
      </EmptyHeader>
      {href ? (
        <Button size="sm" render={<a href={href} />} nativeButton={false}>
          Set up <span className="sr-only">{what}</span>
        </Button>
      ) : null}
    </Empty>
  );
}

function EmptyLine({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Empty inline>
      <EmptyHeader>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      {action}
    </Empty>
  );
}

function NeedsYou({ s }: { s: NonNullable<DashboardProps['needsYou']> }) {
  const [rejecting, setRejecting] = React.useState<NeedsYouRow | null>(null);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState<{ id: string; message: string } | null>(null);
  const rows = s.data ?? [];
  const act = async (id: string, fn: () => void | Promise<void>) => {
    setBusy(id);
    setFailed(null);
    try {
      await fn();
    } catch (err) {
      setFailed({ id, message: err instanceof Error && err.message ? err.message : 'That didn’t go through. Try again.' });
    } finally {
      setBusy(null);
    }
  };
  const closeReject = () => {
    setRejecting(null);
    setReason('');
    setFailed(null);
  };
  const failedRow = failed && !rejecting ? rows.find((r) => r.id === failed.id) : undefined;
  return (
    <SectionCard title="Needs you" section={s} description={rows.length ? `${rows.length} waiting` : undefined}>
      {rows.length ? (
        <ItemGroup divided>
          {rows.slice(0, 5).map((r) => (
            <Item key={r.id} size="sm" className="flex-wrap">
              <ItemContent className="min-w-[60%]">
                <ItemTitle>
                  {r.title}
                  {r.priority === 'high' ? (
                    <Badge tone="warn" size="xs">
                      High
                    </Badge>
                  ) : null}
                </ItemTitle>
                <ItemDescription>
                  {r.owner} · {r.age}
                  {r.estimate !== undefined ? ` · ${r.estimate ?? 'Cost not known'}` : ''}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="ms-auto">
                {r.kind === 'approval' && s.onApprove && s.onReject ? (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setRejecting(r)}>
                      Reject <span className="sr-only">{r.title}</span>
                    </Button>
                    <Button size="sm" variant="primary" busy={busy === r.id} onClick={() => act(r.id, () => s.onApprove!(r.id))}>
                      Approve <span className="sr-only">{r.title}</span>
                    </Button>
                  </>
                ) : r.href ? (
                  <Button size="sm" render={<a href={r.href} />} nativeButton={false}>
                    Open <span className="sr-only">{r.title}</span>
                  </Button>
                ) : null}
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <EmptyLine>Nothing needs you right now.</EmptyLine>
      )}
      {failedRow && failed ? (
        <ErrorLine live>
          {failedRow.title}: {failed.message}
        </ErrorLine>
      ) : null}
      <Dialog open={rejecting != null} onOpenChange={(o) => !o && closeReject()}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Reject {rejecting?.title}</DialogTitle>
            <DialogDescription>The agent sees your reason and stops this step.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Textarea aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why not?" />
            {failed && rejecting && failed.id === rejecting.id ? <ErrorLine live>{failed.message}</ErrorLine> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={closeReject}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={!reason.trim()}
              disabledReason="Give a reason"
              busy={busy === rejecting?.id}
              onClick={() =>
                rejecting &&
                act(rejecting.id, async () => {
                  await s.onReject!(rejecting.id, reason.trim());
                  closeReject();
                })
              }
            >
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

function Spend({ s }: { s: NonNullable<DashboardProps['spend']> }) {
  const d = s.data;
  if (s.state === 'not_configured') {
    return <HeroCard label="Spend this month" state="unconfigured" setupHref={s.setupHref} value={null} caption={s.setupMessage} className="lg:col-span-2" />;
  }
  if ((s.state !== 'ready' && s.state !== 'empty') || !d) {
    const failed = s.state !== 'loading';
    return (
      <HeroCard
        label="Spend this month"
        state={failed ? 'error' : 'loading'}
        value={null}
        caption={s.state === 'timeout' ? 'Took too long.' : failed ? s.error : undefined}
        className="lg:col-span-2"
      >
        {failed && s.onRetry ? (
          <Button size="sm" variant="ghost" className="mt-2 self-start" onClick={s.onRetry}>
            Retry <span className="sr-only">spend</span>
          </Button>
        ) : null}
      </HeroCard>
    );
  }
  const fmt = d.budget?.format ?? ((v: number) => `$${Math.round(v)}`);
  return (
    <HeroCard
      label="Spend this month"
      value={d.total}
      figure={d.total == null ? undefined : <DotNumber value={d.total} size="auto" max={6} label="Spend this month" />}
      delta={d.delta}
      caption={d.unpriced ? `${d.unpriced} events have no price yet` : 'Every event priced'}
      className="lg:col-span-2"
    >
      <div className="mt-5 flex flex-wrap items-center gap-6">
        {d.budget ? (
          <RingGauge size={112} label={`Budget · ${d.budget.state}`} value={d.budget.used} max={d.budget.cap} reference={d.budget.alert} format={fmt} tone={d.budget.state === 'Under' ? 'accent' : 'warn'} />
        ) : null}
        <div className="flex min-w-56 flex-1 flex-col gap-4">
          <ShareBar label="Spend by kind" segments={d.byKind} />
          {d.credits ? <Stat label="Cloud credits" value={d.credits.value} source={d.credits.source} state={d.credits.state} setupHref={d.credits.setupHref} /> : null}
        </div>
      </div>
      {s.href ? (
        <a href={s.href} className="mt-4 inline-flex w-fit items-center gap-1 text-cap text-g-accent-ink no-underline outline-none hover:underline focus-visible:glass-focus">
          Open Usage <ArrowUpRight aria-hidden className="size-3.5" />
        </a>
      ) : null}
    </HeroCard>
  );
}

export function Dashboard({ greeting, status = [], needsYou, doneToday, spend, computers, outputs, quickActions, teamMap, checklist, onTour, className }: DashboardProps) {
  return (
    <Page data-slot="dashboard" className={className}>
      <PageHeader
        title={greeting}
        caption={status.length ? status.join(' · ') : undefined}
        actions={
          onTour ? (
            <Button size="sm" variant="ghost" onClick={onTour}>
              <Compass /> Tour
            </Button>
          ) : undefined
        }
      />
      <PageBody>
        {checklist}
        <div className="grid gap-4 lg:grid-cols-3">
          {spend ? <Spend s={spend} /> : null}
          {needsYou ? <NeedsYou s={needsYou} /> : null}
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          {doneToday ? (
            <SectionCard
              title="Done today"
              section={doneToday}
              description={doneToday.data?.caption}
              action={
                doneToday.state === 'ready' && doneToday.data?.failed ? (
                  <Badge tone="err" size="xs">
                    {doneToday.data.failed} failed
                  </Badge>
                ) : undefined
              }
            >
              {doneToday.data?.rows.length ? (
                <ItemGroup>
                  {doneToday.data.rows.slice(0, 3).map((r) => (
                    <Item key={r.id} size="sm" href={r.href}>
                      <ItemContent>
                        <ItemTitle>{r.title}</ItemTitle>
                        <ItemDescription>{r.kind}</ItemDescription>
                      </ItemContent>
                      <Badge tone={r.status === 'ok' ? 'ok' : 'err'} size="xs">
                        {r.status === 'ok' ? 'Done' : 'Failed'}
                      </Badge>
                    </Item>
                  ))}
                </ItemGroup>
              ) : (
                <EmptyLine>Nothing finished yet today.</EmptyLine>
              )}
            </SectionCard>
          ) : null}
          {computers ? (
            <SectionCard
              title="Computers running"
              section={computers}
              action={computers.state === 'ready' && computers.data?.rows.length ? <BigNumber value={computers.data.rows.length} size="section" aria-label={`${computers.data.rows.length} computers running`} /> : undefined}
              description={
                computers.data?.rows.length
                  ? `${computers.data.perHour != null ? `${computers.data.perHour} per hour` : 'No known rate'}${computers.data.withoutRate ? ` · ${computers.data.withoutRate} without a rate` : ''}`
                  : undefined
              }
            >
              {computers.data?.rows.length ? (
                <ItemGroup divided>
                  {computers.data.rows.map((c) => (
                    <Item key={c.id} size="sm">
                      <ItemContent>
                        <ItemTitle>
                          {c.name}
                          <Badge size="xs">{c.kind}</Badge>
                        </ItemTitle>
                        <ItemDescription>
                          {[c.size, c.rate ?? 'Rate not given', c.runningFor, c.assignee].filter(Boolean).join(' · ')}
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                  ))}
                </ItemGroup>
              ) : (
                <EmptyLine action={computers.createHref ? <Button size="sm" render={<a href={computers.createHref} />} nativeButton={false}>Make a computer</Button> : undefined}>No computers running.</EmptyLine>
              )}
            </SectionCard>
          ) : null}
          {quickActions?.length ? (
            <Card className="flex flex-col gap-3">
              <CardHeader className="p-0">
                <CardTitle>Quick actions</CardTitle>
              </CardHeader>
              <div className="flex flex-col gap-2">
                {quickActions.map((a) =>
                  a.disabledReason ? (
                    <div key={a.id} className="flex items-center gap-2">
                      <Button className="flex-1 justify-start" disabled disabledReason={a.disabledReason}>
                        {a.icon}
                        {a.label}
                      </Button>
                      {a.setupHref ? (
                        <a href={a.setupHref} className="whitespace-nowrap text-cap text-g-accent-ink no-underline outline-none hover:underline focus-visible:glass-focus">
                          Set up <span className="sr-only">{a.label}</span>
                        </a>
                      ) : null}
                    </div>
                  ) : (
                    <Button key={a.id} className="justify-start" render={<a href={a.href} />} nativeButton={false}>
                      {a.icon}
                      {a.label}
                    </Button>
                  ),
                )}
              </div>
            </Card>
          ) : null}
        </div>
        {teamMap || outputs ? (
          <div className="grid gap-4 lg:grid-cols-3">
            {teamMap ? (
              <Card className="flex flex-col gap-3 lg:col-span-2">
                <CardHeader className="p-0">
                  <CardTitle>Team map</CardTitle>
                </CardHeader>
                {teamMap}
              </Card>
            ) : null}
            {outputs ? (
              <SectionCard title="Latest outputs" section={outputs} className={teamMap ? undefined : 'lg:col-span-3'}>
                {outputs.data?.length ? (
                  <div className={cn('grid gap-3', teamMap ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6')}>
                    {outputs.data.slice(0, 6).map((o) => (
                      <a key={o.id} href={o.href} className="group flex flex-col gap-1.5 rounded-input no-underline outline-none focus-visible:glass-focus">
                        <AspectRatio ratio={16 / 9} className="glass-well overflow-hidden rounded-input">
                          {o.thumb ? <img src={o.thumb} alt="" className="size-full object-cover" /> : null}
                        </AspectRatio>
                        <span className="truncate text-[13px] text-g-ink">{o.title}</span>
                        <span className="truncate text-faint text-g-muted">
                          {o.module} · {o.status} · {o.age}
                        </span>
                      </a>
                    ))}
                  </div>
                ) : (
                  <EmptyLine action={outputs.startHref ? <Button size="sm" render={<a href={outputs.startHref} />} nativeButton={false}>Start an edit</Button> : undefined}>No renders or deliverables yet.</EmptyLine>
                )}
              </SectionCard>
            ) : null}
          </div>
        ) : null}
      </PageBody>
    </Page>
  );
}
