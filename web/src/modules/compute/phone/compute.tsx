import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { MonitorUp } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { Page } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { Stat } from '@/components/ui/stat';
import { toast } from '@/components/ui/toast';
import { SetupLink } from '@/modules/connections/public';
import { useOnline } from '@/pwa/runtime';
import type { Computer, LifecycleAction } from '../api';
import { KIND_LABEL, fmtBurn, fmtRate, statusTone, ttlLeft } from '../format';
import { useComputeAction, useComputeSummary, useComputer, useComputers, useNow } from '../hooks';

/**
 * Compute status on a phone (W14-15; W14 §4.3). A summary row (Running, Burn
 * now, Macs online), then one card per machine with its status, rate (or
 * "Rate not given") and time left. Start, Stop, Pause and Resume go through
 * M06's 412 confirm, shown as a bottom sheet with the cost or loss statement.
 * Like approvals they are live only. The detail shows status and details;
 * the Desktop viewer, Terminal, Files and Editor say "Open on a larger
 * screen" (W13's tools stay on the desktop).
 */

export const LARGER_SCREEN = 'Open on a larger screen.';
const LIVE_ONLY = 'Actions need a live connection.';

/** The lifecycle actions a phone offers for a machine in this status. Macs have none (they're yours to turn on). */
export function phoneActions(c: Pick<Computer, 'kind' | 'status'>): LifecycleAction[] {
  if (c.kind === 'own_machine') return [];
  switch (c.status) {
    case 'stopped':
      return ['start'];
    case 'running':
      return ['pause', 'stop'];
    case 'asleep':
      return ['resume', 'stop'];
    default:
      return [];
  }
}

const LABEL: Record<LifecycleAction, string> = { start: 'Start', stop: 'Stop', pause: 'Pause', resume: 'Resume', restart: 'Restart', extend: 'Extend', resize: 'Resize' };

function useActions() {
  const act = useComputeAction();
  const online = useOnline();
  React.useEffect(() => {
    if (act.error) {
      toast.error(act.error);
      act.clearError();
    }
  }, [act]);
  return { ...act, online };
}

function ConfirmSheet({ act }: { act: ReturnType<typeof useActions> }) {
  const d = act.pending?.detail;
  const [busy, setBusy] = React.useState(false);
  return (
    <Drawer open={!!act.pending} onOpenChange={(o) => !o && act.dismiss()}>
      <DrawerContent data-testid="compute-confirm">
        <DrawerHeader>
          <DrawerTitle>{d?.title}</DrawerTitle>
          <DrawerDescription render={<div className="flex flex-col gap-2 text-start" />}>
            {d?.lines.map((l) => (
              <span key={l} className="text-body text-g-ink" data-testid="compute-confirm-line">
                {l}
              </span>
            ))}
            {d?.budget_line ? <span data-testid="compute-budget-line">{d.budget_line}</span> : null}
          </DrawerDescription>
        </DrawerHeader>
        <DrawerFooter>
          {!act.online ? <p className="m-0 text-cap text-g-warn">{LIVE_ONLY}</p> : null}
          <Button
            variant={d?.danger ? 'destructive' : 'primary'}
            className="min-h-12 w-full text-body"
            disabled={busy || !act.online}
            data-testid="compute-confirm-go"
            onClick={async () => {
              setBusy(true);
              try {
                await act.confirm();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {d?.confirm_label ?? 'Confirm'}
          </Button>
          <Button variant="outline" className="min-h-12 w-full text-body" onClick={act.dismiss}>
            Cancel
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

function stamp(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function PhoneComputeList() {
  const list = useComputers();
  const summary = useComputeSummary();
  const act = useActions();
  const now = useNow();
  const s = summary.data;
  const items = list.data?.items ?? [];
  const notSetUp = s?.source.state === 'not_set_up';

  return (
    <Page data-testid="phone-compute" className="gap-3">
      {!act.online && list.data ? <p className="m-0 text-cap text-g-muted">Last updated {stamp(list.dataUpdatedAt)}</p> : null}
      <Card data-testid="compute-summary">
        <CardContent className="grid grid-cols-3 gap-3 py-4">
          <Stat label="Running" value={s ? s.running : null} source="machines" state={summary.isPending ? 'loading' : summary.error && !s ? 'error' : 'ready'} />
          <Stat label="Burn now" value={s ? (fmtBurn(s.burn_cents_per_hour) ?? null) : null} source={s && s.unknown_rate_count ? `${s.unknown_rate_count} rate not given` : 'from rates'} state={summary.isPending ? 'loading' : summary.error && !s ? 'error' : 'ready'} />
          <Stat label="Macs online" value={s ? `${s.macs_online}/${s.macs_total}` : null} source="workers" state={summary.isPending ? 'loading' : summary.error && !s ? 'error' : 'ready'} />
        </CardContent>
      </Card>
      {notSetUp ? (
        <p className="m-0 flex flex-wrap items-center gap-2 text-cap text-g-muted" data-testid="compute-not-set-up">
          Cloud computers aren&apos;t set up. <SetupLink slug="miosa" returnTo="/compute" />
        </p>
      ) : null}
      {list.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : list.error && !list.data ? (
        <p className="m-0 text-body text-g-err">{list.error.message}</p>
      ) : items.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="compute-cards">
          {items.map((c) => (
            <li key={c.id}>
              <MachineCard c={c} now={now} act={act} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 py-4 text-body text-g-muted" data-testid="compute-none">
          No machines yet. Add one from a larger screen.
        </p>
      )}
      <ConfirmSheet act={act} />
    </Page>
  );
}

function MachineCard({ c, now, act }: { c: Computer; now: number; act: ReturnType<typeof useActions> }) {
  const actions = phoneActions(c);
  const rate = fmtRate(c.rate?.cents_per_hour ?? null);
  const left = ttlLeft(c.ttl_expires_at, now);
  return (
    <Card data-testid="compute-card" data-computer={c.id} data-status={c.status}>
      <CardContent className="flex flex-col gap-3 py-3">
        <Link to="/compute/$computerId" params={{ computerId: c.id }} className="flex min-h-11 items-start gap-3 outline-none focus-visible:glass-focus">
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-body text-g-ink">{c.name}</span>
            <span className="text-cap text-g-muted">{KIND_LABEL[c.kind]}</span>
          </span>
          <Badge tone={statusTone(c.status)} dot data-testid="compute-status">
            {c.status_text || c.status}
          </Badge>
        </Link>
        <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-1 text-cap">
          <dt className="text-g-muted">Rate</dt>
          <dd className="m-0 text-g-ink" data-testid="compute-rate">
            {rate ?? 'Rate not given'}
          </dd>
          <dt className="text-g-muted">Time left</dt>
          <dd className="m-0 text-g-ink">{left ?? (c.always_on ? 'Always on' : '—')}</dd>
        </dl>
        {actions.length ? (
          <div className="grid grid-cols-2 gap-2">
            {actions.map((a) => (
              <Button key={a} variant={a === 'start' || a === 'resume' ? 'primary' : 'outline'} className="min-h-11" disabled={!act.online || act.busy} onClick={() => void act.ask(c.id, a)} data-testid={`compute-${a}`}>
                {LABEL[a]}
              </Button>
            ))}
          </div>
        ) : null}
        {actions.length && !act.online ? <p className="m-0 text-cap text-g-warn">{LIVE_ONLY}</p> : null}
      </CardContent>
    </Card>
  );
}

export function PhoneComputer({ id }: { id: string }) {
  const q = useComputer(id);
  const act = useActions();
  const now = useNow();
  const c = q.data;
  if (q.isPending) return <Skeleton className="h-40 w-full" />;
  if (!c) return <p className="m-0 p-4 text-body text-g-muted">{q.error?.message ?? 'This machine was not found.'}</p>;
  const tools = ['Desktop viewer', 'Terminal', 'Files', 'Editor'];
  return (
    <Page data-testid="phone-computer" className="gap-3">
      <MachineCard c={c} now={now} act={act} />
      <Card>
        <CardContent className="py-3">
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
            <dt className="text-g-muted">Status</dt>
            <dd className="m-0 text-g-ink">{c.status_reason || c.status_text || c.status}</dd>
            {c.size ? (
              <>
                <dt className="text-g-muted">Size</dt>
                <dd className="m-0 text-g-ink">{String(c.size)}</dd>
              </>
            ) : null}
            {c.region ? (
              <>
                <dt className="text-g-muted">Region</dt>
                <dd className="m-0 text-g-ink">{c.region}</dd>
              </>
            ) : null}
            {c.hostname ? (
              <>
                <dt className="text-g-muted">Host</dt>
                <dd className="m-0 break-all text-g-ink">{c.hostname}</dd>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>
      <Card data-testid="phone-computer-tools">
        <CardContent className="flex flex-col py-2">
          {tools.map((t) => (
            <div key={t} className="flex min-h-12 items-center gap-3" data-testid="phone-larger-screen">
              <MonitorUp className="size-4 text-g-muted" aria-hidden />
              <span className="flex-1 text-body text-g-ink">{t}</span>
              <span className="text-cap text-g-muted">{LARGER_SCREEN}</span>
            </div>
          ))}
        </CardContent>
      </Card>
      <ConfirmSheet act={act} />
    </Page>
  );
}
