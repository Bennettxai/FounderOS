import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronRight, Cloud, Laptop, Monitor, Server } from 'lucide-react';
import { DeviceTile, DeviceTileAdd, type DeviceKind, type DeviceTone } from '@/components/ui/device-tile';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Card } from '@/components/ui/card';
import { CodeBlock } from '@/components/ui/code-block';
import { Confirmation } from '@/components/ui/confirmation';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { NumberField } from '@/components/ui/number-field';
import { Progress } from '@/components/ui/progress';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { DotNumber } from '@/components/ui/dot-number';
import { Stat } from '@/components/ui/stat';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Muted } from '@/components/ui/typography';
import { sse } from '@/api/stream';
import { useScreenContext } from '@/modules/agents/public';
import { addMachine, type MachineResult } from '@/modules/compute/api';
import {
  addCloudWorkers,
  answerRun,
  approvalOf,
  cancelJob,
  createWorkerProfile,
  deleteWorker,
  moveJob,
  patchWorker,
  pauseQueue,
  pauseWorker,
  presetsQuery,
  queueQuery,
  reorderQueue,
  rerender,
  resizeWorker,
  studioKeys,
  workersQuery,
  type QueueView,
  type Run,
  type Device,
  type ReviewRow,
  type Worker,
  type WorkerList,
} from './api';
import { SetupLink } from '@/modules/connections/public';
import { QueueRunning, jobTitle, type RunningItem } from './queue-running';
import { cn } from '@/lib/utils';
import { age, isFakeWorker, perHour, shortSha, workerState } from './model';
import { NotSetUp, StudioErrorLine, atLeast, messageOf, useConfirmGate, useStudioRole, useStudioStatus } from './states';

const SETUP_STEPS = ['Starting the machine', 'Uploading tools and skills', 'Installing tools', 'Connecting storage', 'Joining the network', 'Test edit', 'Ready'];
const SIZES = ['xs', 'small', 'medium', 'large', 'xl'];

/** The queue stream (§5.5): `run` patches the running run in place, `queue` refetches. */
function useQueueStream(enabled: boolean) {
  const qc = useQueryClient();
  React.useEffect(() => {
    if (!enabled) return;
    const h = sse(
      '/api/v1/fos/studio/queue/stream',
      (m) => {
        if (m.event === 'queue') return void qc.invalidateQueries({ queryKey: studioKeys.queue });
        if (m.event !== 'run') return;
        let d: Partial<Run> & { run_id?: string };
        try {
          d = JSON.parse(m.data);
        } catch {
          return;
        }
        qc.setQueryData<QueueView>(studioKeys.queue, (q) =>
          q ? { ...q, running: q.running.map((r) => (r.run && r.run.id === d.run_id ? { ...r, run: { ...r.run, ...d, id: r.run.id } as Run } : r)) } : q,
        );
      },
      { events: ['run', 'queue'] },
    );
    return () => h.close();
  }, [enabled, qc]);
}

/**
 * Queue and computers (W09-19 to W09-26), in GladOS's order: the summary row,
 * the machines as device tiles (each opens its window), the running job,
 * Up next with waiting and held, waiting for your review, failed today. The
 * page scrolls; nothing scrolls inside it. A member sees only their own jobs.
 */
export function QueueScreen({ worker: focus }: { worker?: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { role } = useStudioRole();
  const status = useStudioStatus();
  const q = useQuery(queueQuery);
  const workers = useQuery(workersQuery);
  const manager = atLeast(role, 'manager');
  const admin = atLeast(role, 'admin');
  const [registering, setRegistering] = React.useState(false);
  const [cloud, setCloud] = React.useState(false);
  const [machine, setMachine] = React.useState<string | null>(focus ?? null);
  useQueueStream(q.isSuccess);

  useScreenContext({
    title: 'Studio queue',
    selectedIds: [...(q.data?.running.map((r) => `request:${r.job.id}`) ?? []), ...(focus ? [`worker:${focus}`] : [])],
    summary: q.data
      ? `${q.data.running.length} running (${q.data.running.map((r) => `${jobTitle(r.job)}: ${r.run?.phase ?? 'starting'}`).join('; ')}). ${q.data.waiting.length} waiting (${q.data.waiting.map((w) => w.reason).join('; ')}). ${q.data.review.length} waiting for review.`
      : undefined,
  });

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      const out = await fn();
      toast({ title: approvalOf(out) ? 'Waiting for approval' : done, tone: 'ok' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };

  if (q.isPending) return <Skeleton lines={6} data-testid="queue-loading" />;
  if (q.error) return <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />;
  const v = q.data;
  const list = workers.data?.items ?? [];
  const byWorker = new Map(v.running.filter((r) => r.worker).map((r) => [r.worker!.id, r]));
  const running: RunningItem[] = v.running.map((r) => ({
    job: r.job,
    run: r.run,
    worker: r.worker ? { name: r.worker.name, status: workerState(r.worker) } : null,
    question:
      r.run?.question && !r.run.answer ? (
        <div data-testid="queue-question">
          <Confirmation
            title={`${jobTitle(r.job)} asks: ${r.run.question}`}
            status="pending"
            approveLabel="Approve"
            denyLabel="Decline"
            onApprove={manager ? () => act(() => answerRun(r.run!.id, 'approved'), 'Answered') : undefined}
            onDeny={manager ? () => act(() => answerRun(r.run!.id, 'declined'), 'Answered') : undefined}
          />
        </div>
      ) : undefined,
  }));
  const idle = list.filter((w) => !byWorker.has(w.id)).map((w) => ({ id: w.id, name: w.name, status: workerState(w) }));
  const open = list.find((w) => w.id === machine) ?? null;

  return (
    <div className="flex flex-col gap-6" data-testid="queue">
      <SummaryRow view={v} spend={workers.data?.spend} manager={manager} miosa={status.ready('miosa')} onPause={(on) => void act(() => pauseQueue(!on), on ? 'Queue resumed' : 'Queue paused')} />
      {!status.isPending && !status.ready('glassjaw') ? <NotSetUp dep="glassjaw" /> : null}
      {v.paused ? (
        <Alert tone="warn" data-testid="queue-paused">
          <AlertTitle>Queue paused</AlertTitle>
          <AlertDescription>Nothing new starts until you resume it.</AlertDescription>
          {manager ? (
            <AlertAction>
              <Button size="sm" variant="outline" onClick={() => void act(() => pauseQueue(false), 'Queue resumed')}>
                Resume
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}

      <section aria-label="Machines" className="flex flex-col gap-3" data-layout="studio-queue.machines" data-region="studio.queue.machines" data-testid="queue-machines">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">Machines</h2>
          <span className="ms-auto flex flex-wrap gap-2">
            {admin ? (
              <Button size="sm" variant="ghost" render={<Link to="/compute" />} data-testid="presets">
                Presets
              </Button>
            ) : null}
            {admin ? (
              <Button size="sm" variant="outline" onClick={() => setRegistering(true)} data-testid="register-mac">
                Register a Mac
              </Button>
            ) : null}
            {admin ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setCloud(true)}
                disabled={!status.ready('miosa')}
                disabledReason={status.ready('miosa') ? undefined : 'Cloud workers (MIOSA) is not set up.'}
                data-testid="add-cloud"
              >
                Add cloud workers
              </Button>
            ) : null}
          </span>
        </div>
        <div className="flex flex-wrap gap-3" data-testid="device-tiles">
          {list.length ? (
            list.map((w, i) => (
              <WorkerTile key={w.id} w={w} first={i === 0} selected={machine === w.id} onOpen={() => setMachine(w.id)} busyWith={byWorker.get(w.id)?.job ? jobTitle(byWorker.get(w.id)!.job) : null} />
            ))
          ) : (
            <DeviceTileAdd
              label="Add a machine"
              onClick={admin ? () => setRegistering(true) : undefined}
              disabled={!admin}
              title={admin ? 'Register a Mac or add cloud workers' : 'An admin adds machines'}
              className="flex-none disabled:cursor-default"
              data-layout="studio-queue.tile"
              data-testid="add-machine-tile"
            />
          )}
        </div>
      </section>

      <QueueRunning
        items={running}
        idle={idle}
        next={v.next}
        readOnly={!manager}
        onCancel={manager ? (id) => act(() => cancelJob(id), 'Cancel requested') : undefined}
        onTalk={(id) => {
          const j = v.running.find((r) => r.job.id === id)?.job;
          if (j?.edit_id) void navigate({ to: '/studio', search: { about: `edit:${j.edit_id}` } });
        }}
        onReorder={manager ? (ids) => void act(() => reorderQueue(ids), 'Queue reordered') : undefined}
        onRegisterWorker={admin ? () => setRegistering(true) : undefined}
      />

      {v.waiting.length ? (
        <section aria-label="Waiting on a machine" className="flex flex-col gap-2" data-testid="queue-waiting">
          <h2 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">Waiting on a machine</h2>
          <ItemGroup divided>
            {v.waiting.map((w) => (
              <Item key={w.job.id} size="sm">
                <ItemContent>
                  <ItemTitle>{jobTitle(w.job)}</ItemTitle>
                  <ItemDescription>
                    <Badge size="xs" tone="warn" data-testid="waiting-reason">
                      {w.reason}
                    </Badge>
                  </ItemDescription>
                </ItemContent>
                {manager ? (
                  <ItemActions>
                    <Select
                      value={w.job.worker_id ?? '__any'}
                      onValueChange={(x) => void act(() => moveJob(w.job.id, x === '__any' ? null : String(x)), 'Moved')}
                      items={[{ value: '__any', label: 'Any free worker' }, ...list.map((x) => ({ value: x.id, label: x.name }))]}
                    >
                      <SelectTrigger size="sm" aria-label={`Move ${jobTitle(w.job)} to`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__any">Any free worker</SelectItem>
                        {list.map((x) => (
                          <SelectItem key={x.id} value={x.id}>
                            {x.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </ItemActions>
                ) : null}
              </Item>
            ))}
          </ItemGroup>
        </section>
      ) : null}
      {v.held.length ? (
        <section aria-label="Held" className="flex flex-col gap-2">
          <h2 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">Held</h2>
          {v.held.map((j) => (
            <Badge key={j.id} tone="warn" className="self-start" data-testid="held">
              {jobTitle(j)}: {j.waiting_reason ?? 'Waiting for the colour grade on a Mac'}
            </Badge>
          ))}
        </section>
      ) : null}

      <ReviewRows rows={v.review} />

      {v.failed_today.length ? (
        <section aria-label="Failed today" className="flex flex-col gap-2" data-testid="failed-today">
          <h2 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">Failed today</h2>
          <ItemGroup divided>
            {v.failed_today.map((j) => (
              <Item key={j.id} size="sm">
                <ItemContent>
                  <ItemTitle>{jobTitle(j)}</ItemTitle>
                  <ItemDescription className="text-g-err">{j.reason}</ItemDescription>
                </ItemContent>
                {manager && j.edit_id ? (
                  <ItemActions>
                    <Button size="sm" variant="ghost" onClick={() => void act(() => rerender(j.edit_id!, { confirm: true }), 'Queued again')}>
                      Retry
                    </Button>
                  </ItemActions>
                ) : null}
              </Item>
            ))}
          </ItemGroup>
        </section>
      ) : null}
      {open ? <MachineWindow w={open} manager={manager} admin={admin} onClose={() => setMachine(null)} busyWith={byWorker.get(open.id)?.job ? jobTitle(byWorker.get(open.id)!.job) : null} /> : null}
      {registering ? <RegisterMacDialog onClose={() => setRegistering(false)} /> : null}
      {cloud ? <CloudWorkersDialog onClose={() => setCloud(false)} /> : null}
    </div>
  );
}

function etaText(s: number | null | undefined): string | null {
  if (s == null) return null;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/**
 * The summary row (W09-19): the Queue card and the Spend card at 2 : 1,
 * 144 px tall, as GladOS's queue strip.
 */
function SummaryRow({ view: v, spend, manager, miosa, onPause }: { view: QueueView; spend: WorkerList['spend'] | undefined; manager: boolean; miosa: boolean; onPause: (on: boolean) => void }) {
  const sm = v.summary;
  return (
    <div className="grid gap-4 md:grid-cols-[2fr_1fr]" data-testid="queue-summary">
      <Card padding="sm" className="flex min-h-[144px] flex-col justify-between gap-1.5" data-layout="studio-queue.summary" data-region="studio.queue.summary" data-testid="queue-header">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[15px] font-medium text-g-ink">Queue</span>
          <Muted data-testid="queue-pct">{sm.in_queue ? `${sm.pct}% of the queue done` : 'Nothing in the queue'}</Muted>
          {manager ? (
            <Switch className="ms-auto" checked={!v.paused} onCheckedChange={onPause} data-testid="queue-switch">
              {v.paused ? 'Off' : 'On'}
            </Switch>
          ) : null}
        </div>
        <Progress value={sm.pct} size="sm" label={`${sm.pct}% of the queue done`} />
        <div className="grid grid-cols-4 gap-3 [&_[data-slot=stat]]:gap-1" data-testid="queue-numbers">
          {[
            ['In queue', sm.in_queue],
            ['Running', sm.running],
            ['Waiting', sm.waiting],
          ].map(([label, n]) => (
            <div key={label as string} className="flex flex-col gap-0.5">
              <DotNumber value={n as number} size={3} label={label as string} />
              <Muted>{label}</Muted>
            </div>
          ))}
          <div className="flex flex-col gap-0.5" data-testid="queue-eta">
            {sm.eta_s != null ? <DotNumber value={etaText(sm.eta_s)} size={3} label="Time left" /> : <span className="text-[13px] text-g-muted">Not reported</span>}
            <Muted>Time left</Muted>
          </div>
        </div>
      </Card>
      <Card padding="sm" className="flex min-h-[144px] flex-col justify-between gap-2" data-layout="studio-queue.spend" data-region="studio.queue.spend" data-testid="spend-card" data-depends="miosa">
        {miosa ? (
          <>
            <div className="flex items-baseline gap-1" data-testid="spend-rate">
              <span className="me-auto self-start text-cap uppercase tracking-wider text-g-muted">Spend</span>
              {spend && spend.cents_per_hour != null ? (
                <>
                  <DotNumber value={(spend.cents_per_hour / 100).toFixed(2)} size={3} label="Dollars an hour" />
                  <Muted>/h</Muted>
                </>
              ) : (
                <span className="text-[15px] text-g-muted">Rate not given</span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2 [&_[data-slot=stat]]:gap-1">
              <Stat label="Per day" value={spend?.cents_per_day_estimate != null ? `$${(spend.cents_per_day_estimate / 100).toFixed(2)}` : null} source="Studio workers" />
              <Stat label="Running" value={spend ? spend.on : null} source="Studio workers" />
              <Stat label="Credits left" value={spend?.credits_left ?? null} source="MIOSA" />
            </div>
          </>
        ) : (
          <div className="flex flex-col items-start gap-2" data-testid="spend-not-configured">
            <span className="text-cap uppercase tracking-wider text-g-muted">Spend</span>
            <Badge variant="outline">Not configured</Badge>
            <Muted>Cloud workers need MIOSA. Your Mac still takes work.</Muted>
            <SetupLink slug="miosa" />
          </div>
        )}
      </Card>
    </div>
  );
}

const DEVICE_LABEL: Record<Device, string> = { macbook: 'MacBook', imac: 'iMac', mac_mini: 'Mac mini', mac_studio: 'Mac Studio', mac_pro: 'Mac Pro', cloud: 'Cloud' };

const KIND_ICON: Record<DeviceKind, React.ElementType> = { laptop: Laptop, desktop: Monitor, mini: Server, server: Server, cloud: Cloud };

/**
 * The machine window's device picture (L-W09-3: Brody is choosing between
 * drawn pictures, a slot with a drawn stand-in, or the macOS images). The
 * tiles use the kit DeviceTile's own icon for the kind; this shows the same
 * icon at the window's size until the pictures land.
 */
export function DevicePicture({ device, kind, className }: { device: Device | null | undefined; kind: string; className?: string }) {
  const d = device ?? (kind === 'cloud' ? 'cloud' : null);
  const Icon = KIND_ICON[deviceKind(device, kind)];
  return (
    <span className={cn('inline-flex items-center justify-center text-g-muted', className)} data-slot="device-picture" data-device={d ?? 'mac'} aria-hidden>
      <Icon className="size-6" />
    </span>
  );
}

function tileState(w: Worker, busyWith: string | null): string {
  if (!w.online) return w.last_seen_at ? `Offline ${age(w.last_seen_at)}` : 'Offline';
  if (busyWith || w.state === 'busy') return 'Busy';
  return workerState(w).label === 'Idle' ? 'Ready' : workerState(w).label;
}

/** The kit tile's tone: online and busy light its glow; asleep, stopped and stopping read offline. */
export function deviceTone(w: Pick<Worker, 'online' | 'state'>, busyWith: string | null): DeviceTone {
  if (w.state === 'failed') return 'error';
  if (!w.online || w.state === 'offline' || w.state === 'asleep' || w.state === 'stopped' || w.state === 'stopping') return 'offline';
  if (busyWith || w.state === 'busy' || w.state === 'starting') return 'busy';
  return 'online';
}

/** The kit tile's stroke icon for the device (its pictures wait on L-W09-3). */
export function deviceKind(device: Device | null | undefined, kind: string): DeviceKind {
  const d = device ?? (kind === 'cloud' ? 'cloud' : null);
  if (d === 'cloud') return 'cloud';
  if (d === 'macbook') return 'laptop';
  if (d === 'mac_mini' || d === 'mac_studio') return 'mini';
  if (d === 'mac_pro') return 'server';
  return 'desktop';
}

/** One machine (W09-20): the kit device tile, 221 x 60, with its state line, dot and glow while online. */
function WorkerTile({ w, first, selected, onOpen, busyWith }: { w: Worker; first: boolean; selected: boolean; onOpen: () => void; busyWith: string | null }) {
  return (
    <DeviceTile
      name={w.name}
      status={tileState(w, busyWith)}
      tone={deviceTone(w, busyWith)}
      kind={deviceKind(w.device, w.kind)}
      selected={selected}
      live={w.online}
      onClick={onOpen}
      className="flex-none"
      data-layout={first ? 'studio-queue.tile' : undefined}
      data-testid="worker-tile"
      data-worker={w.id}
      data-state={w.state}
    />
  );
}

/** Waiting for your review (W09-25): unread dot, poster, title, "v{n} · {when}", a chevron to Watch. */
function ReviewRows({ rows }: { rows: ReviewRow[] }) {
  const navigate = useNavigate();
  const fresh = rows.filter((r) => r.unseen).length;
  return (
    <section aria-label="Waiting for your review" className="flex flex-col gap-2" data-layout="studio-queue.review" data-region="studio.queue.review" data-testid="queue-review">
      <h2 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">
        Waiting for your review ({rows.length}){fresh ? ` · ${fresh} new` : ''}
      </h2>
      {rows.length ? (
        <ItemGroup divided>
          {rows.map((r) => (
            <Item key={r.edit_id} size="sm" onClick={() => void navigate({ to: '/studio/videos/$id', params: { id: r.edit_id } })} data-testid="review-row" data-unseen={r.unseen ? '' : undefined}>
              <span className={cn('size-2 flex-none rounded-full', r.unseen ? 'bg-g-accent' : 'bg-transparent')} aria-label={r.unseen ? 'New' : undefined} role={r.unseen ? 'img' : undefined} />
              <span className="w-6 flex-none">
                <AspectRatio ratio={9 / 16}>{r.poster_url ? <img src={r.poster_url} alt="" className="size-full rounded-[4px] object-cover" /> : null}</AspectRatio>
              </span>
              <ItemContent>
                <ItemTitle>{r.name}</ItemTitle>
                <ItemDescription>
                  v{r.version} · {age(r.created_at) ?? r.created_at.slice(0, 10)}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <ChevronRight className="size-4 text-g-muted" />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted>Nothing is waiting for your review.</Muted>
      )}
    </section>
  );
}

/**
 * The machine window (W09-22): a 480 px dialog with the device picture;
 * Status, Last seen, Rate and Grades; Takes work; the device picker; for
 * cloud machines size, Pause and Resume, Delete stating the loss, the boot log
 * and the 7 setup steps. Every 2.0 tile field stays: missing caps, the
 * version line, the Fake worker badge, the Compute machine page.
 */
function MachineWindow({ w, manager, admin, onClose, busyWith }: { w: Worker; manager: boolean; admin: boolean; onClose: () => void; busyWith: string | null }) {
  const qc = useQueryClient();
  const gate = useConfirmGate();
  const st = workerState(w);
  const rate = perHour(w.cents_per_hour);
  const act = async (fn: (confirm: boolean) => Promise<unknown>, done: string) => {
    try {
      const out = await gate.run(fn);
      if (out !== null) toast({ title: approvalOf(out) ? 'Waiting for approval' : done, tone: 'ok' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  const devices: Device[] = w.kind === 'cloud' ? ['cloud'] : ['macbook', 'imac', 'mac_mini', 'mac_studio', 'mac_pro'];
  return (
    // Focus stays in the window, and the queue under it still scrolls, as GladOS's machine view does (research 01 §6).
    <Dialog open modal="trap-focus" onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="w-[480px] max-w-[calc(100vw-32px)]" data-layout="studio-queue.modal" data-testid="machine-window" data-worker={w.id} data-state={w.state}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {w.name}
            {isFakeWorker(w) ? (
              <Badge size="xs" tone="warn" variant="outline" data-testid="fake-worker">
                Fake worker
              </Badge>
            ) : null}
          </DialogTitle>
          <DialogDescription>{w.kind === 'mac' ? (w.device ? DEVICE_LABEL[w.device] : 'Mac') : 'Cloud worker'}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <div className="flex justify-center py-2">
            <DevicePicture device={w.device} kind={w.kind} className="size-20 [&_svg]:size-12" />
          </div>
          <div className="grid grid-cols-2 gap-3" data-testid="machine-facts">
            <Stat label="Status" value={busyWith ? `Busy with ${busyWith}` : st.label} source="Studio workers" data-testid="machine-status" />
            <Stat label="Last seen" value={w.last_seen_at ? `${age(w.last_seen_at)} ago` : 'Never'} source="M06" />
            <Stat label="Rate" value={w.kind === 'mac' ? 'Free (your machine)' : rate ? `About ${rate}` : 'Rate not given'} source="Studio workers" data-testid="machine-rate" />
            <Stat label="Grades" value={w.can_grade ? 'Yes' : 'No'} source="Studio workers" />
          </div>
          {w.setup_step < 7 && w.kind === 'cloud' ? (
            <Progress value={Math.round((w.setup_step / 7) * 100)} size="sm" label={`Setup: ${SETUP_STEPS[w.setup_step] ?? 'Starting'} (${w.setup_step} of 7)`} data-testid="setup-steps" />
          ) : null}
          {w.behind && w.self_check?.version ? <Muted>Updating to the release before it takes work</Muted> : null}
          {w.self_check && !w.self_check.ok ? <ErrorLine>Self-check failed: {w.self_check.failing.slice(0, 4).join(', ')}</ErrorLine> : null}
          {w.missing_caps.length ? <Muted data-testid="missing-caps">Can't {w.missing_caps.join(', ')} yet</Muted> : null}
          <Muted data-testid="version-line">
            {w.bundle_version ? `on ${shortSha(w.bundle_version)}` : 'No bundle yet'}
            {w.caps.length ? ` · ${w.caps.join(', ')}` : ''}
          </Muted>
          {w.state === 'failed' && w.boot_log ? <CodeBlock code={w.boot_log} language="text" filename="Boot log" /> : null}
          {manager ? (
            <div className="flex flex-col gap-3">
              <Switch checked={w.takes_work} onCheckedChange={(c) => void act(() => patchWorker(w.id, { takes_work: c }), c ? 'Takes work' : 'Takes no work')} data-testid="takes-work">
                Takes work
              </Switch>
              {w.kind === 'mac' ? (
                <Field>
                  <FieldLabel>Which Mac is it?</FieldLabel>
                  <Select
                    value={w.device ?? ''}
                    onValueChange={(d) => void act(() => patchWorker(w.id, { device: String(d) as Device }), 'Saved')}
                    items={devices.map((d) => ({ value: d, label: DEVICE_LABEL[d] }))}
                  >
                    <SelectTrigger size="sm" aria-label={`Which Mac ${w.name} is`} data-testid="pick-device">
                      <SelectValue placeholder="Pick the model" />
                    </SelectTrigger>
                    <SelectContent>
                      {devices.map((d) => (
                        <SelectItem key={d} value={d}>
                          {DEVICE_LABEL[d]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => void act((confirm) => pauseWorker(w.id, !w.paused, confirm), w.paused ? 'Resumed' : 'Paused')}>
                  {w.paused ? 'Resume' : 'Pause'}
                </Button>
                {admin && w.kind === 'cloud' ? (
                  <Select value={w.size ?? ''} onValueChange={(sz) => void act((confirm) => resizeWorker(w.id, String(sz), confirm), 'Resizing')} items={SIZES.map((x) => ({ value: x, label: x }))}>
                    <SelectTrigger size="sm" aria-label={`Resize ${w.name}`}>
                      <SelectValue placeholder="Size" />
                    </SelectTrigger>
                    <SelectContent>
                      {SIZES.map((x) => (
                        <SelectItem key={x} value={x}>
                          {x}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                {admin ? (
                  <Button size="sm" variant="ghost" onClick={() => void act(() => patchWorker(w.id, { enabled: !w.enabled }), w.enabled ? 'Disabled' : 'Enabled')}>
                    {w.enabled ? 'Disable' : 'Enable'}
                  </Button>
                ) : null}
                {admin ? (
                  <AlertDialog tone="danger">
                    <AlertDialogTrigger render={<Button size="sm" variant="ghost" />}>Delete</AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete {w.name}?</AlertDialogTitle>
                        <AlertDialogDescription>
                          {w.kind === 'cloud' ? 'The cloud box and its disk are destroyed.' : 'Studio forgets this Mac. Its token stays until you revoke it in Compute.'}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Keep it</AlertDialogCancel>
                        <AlertDialogAction onAction={() => act(() => deleteWorker(w.id), 'Deleted')}>Delete</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                ) : null}
              </div>
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Button size="sm" variant="link" render={<Link to="/compute/$computerId" params={{ computerId: w.computer_id }} />}>
                Machine page
              </Button>
            </TooltipTrigger>
            <TooltipContent>Rotate or revoke its token in Compute.</TooltipContent>
          </Tooltip>
        </DialogFooter>
        {gate.dialog}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Register a Mac (§3.13, admin): M06's registration with role
 * studio_worker (the token shown once, the install command; R1), then the
 * Studio step: can it grade, which creates the Studio profile.
 */
function RegisterMacDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState('');
  const [made, setMade] = React.useState<MachineResult | null>(null);
  const [canGrade, setCanGrade] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade(await addMachine({ name: name.trim(), platform: 'macos', role: 'studio_worker' }));
      void qc.invalidateQueries({ queryKey: ['compute'] });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const profile = async () => {
    if (!made) return;
    setBusy(true);
    try {
      await createWorkerProfile(made.computer.id, canGrade);
      toast({ title: `${made.computer.name} joined Studio`, tone: 'ok' });
      void qc.invalidateQueries({ queryKey: studioKeys.all });
      onClose();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent data-testid="register-mac-dialog">
        <DialogHeader>
          <DialogTitle>Register a Mac</DialogTitle>
          <DialogDescription>Your Mac pulls Studio work from FounderOS. It never costs compute credits.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {!made ? (
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Edit bay Mac" aria-label="Mac name" />
            </Field>
          ) : (
            <>
              <Muted>The machine token. You won't see this again.</Muted>
              <CodeBlock code={made.token} language="text" filename="Machine token" wrap />
              <Muted>On the Mac, run this in Terminal.</Muted>
              <CodeBlock code={made.install.command} language="sh" filename="Terminal" wrap />
              <Switch checked={canGrade} onCheckedChange={setCanGrade} data-testid="can-grade">
                This Mac can grade (DaVinci Resolve)
              </Switch>
            </>
          )}
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          {!made ? (
            <Button variant="primary" busy={busy} disabled={!name.trim()} onClick={() => void make()} data-testid="register-make">
              Make token
            </Button>
          ) : (
            <Button variant="primary" busy={busy} onClick={() => void profile()} data-testid="register-profile">
              Add to Studio
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Add cloud workers (§3.13, admin): count 1 to 20, a preset, idle minutes 5 to 240; Confirm shows the hourly total. */
function CloudWorkersDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const gate = useConfirmGate();
  const presets = useQuery(presetsQuery);
  const [count, setCount] = React.useState<number>(1);
  const [preset, setPreset] = React.useState('light');
  const [idle, setIdle] = React.useState<number>(15);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const options = [
    { id: 'light', name: 'Light', size: 'small' },
    { id: 'standard', name: 'Standard', size: 'medium' },
    { id: 'heavy-render', name: 'Heavy render', size: 'large' },
    ...(presets.data?.items ?? []).filter((p) => !p.builtin).map((p) => ({ id: p.id, name: p.name, size: p.size })),
  ];
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await gate.run((confirm) => addCloudWorkers({ count, preset_id: preset, idle_stop_min: idle, confirm }), 'Confirm the hourly cost');
      if (out) {
        toast({ title: `${out.made.length} cloud ${out.made.length === 1 ? 'worker' : 'workers'} starting`, tone: 'ok' });
        if (out.failed) toast({ title: out.failed.error, tone: 'err' });
        void qc.invalidateQueries({ queryKey: studioKeys.all });
        onClose();
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
        <DialogContent data-testid="cloud-dialog">
          <DialogHeader>
            <DialogTitle>Add cloud workers</DialogTitle>
            <DialogDescription>MIOSA boxes that run edits and pause themselves when idle.</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            <Field>
              <FieldLabel>How many</FieldLabel>
              <NumberField min={1} max={20} value={count} onValueChange={(n) => setCount(n ?? 1)} aria-label="How many workers" />
            </Field>
            <RadioGroup value={preset} onValueChange={(v) => setPreset(String(v))} aria-label="Preset">
              {options.map((o) => (
                <RadioGroupItem key={o.id} value={o.id} description={o.size}>
                  {o.name}
                </RadioGroupItem>
              ))}
            </RadioGroup>
            <Field>
              <FieldLabel>Pause after idle (minutes)</FieldLabel>
              <NumberField min={5} max={240} value={idle} onValueChange={(n) => setIdle(n ?? 15)} aria-label="Idle minutes" />
            </Field>
            <Muted>The hourly rate shows before anything starts.</Muted>
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" busy={busy} onClick={() => void go()} data-testid="cloud-go">
              Add workers
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {gate.dialog}
    </>
  );
}
