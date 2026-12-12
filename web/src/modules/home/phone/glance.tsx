import * as React from 'react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BellRing, ChevronRight, X } from 'lucide-react';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Page } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { Stat } from '@/components/ui/stat';
import { TickStrip } from '@/components/ui/tick-strip';
import { toast } from '@/components/ui/toast';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';
import { formatCompact, formatMoney } from '@/lib/format';
import { setupHrefFor } from '@/modules/connections/model';
import { useOnline } from '@/pwa/runtime';
import { PUSH_CARD_KEY, PUSH_LINES, currentPushState, turnOnPush, vapidKeyQuery, type PushState } from '@/pwa/push';

/**
 * Home at a glance on a phone (W14-05; W14 §4.3): one lean read,
 * GET /api/v1/fos/phone/glance. The first 390 x 844 viewport holds revenue
 * and Needs you; the page is at most two viewports tall (GladOS's phone Home
 * ran to about 3,900 px, R01 §1). Each card keeps its own state (§3.3): a
 * real zero, a dash for no data, or Not configured with Set up.
 */

export type Glance = components['schemas']['Glance'];

export const glanceQuery = queryOptions({
  queryKey: ['phone', 'glance'] as const,
  queryFn: async (): Promise<Glance> => {
    const { data, error, response } = await reach(() => api.GET('/api/v1/fos/phone/glance', { params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' } } }));
    if (!response.ok || !data) {
      const { message, code } = errorBodyMessage(error);
      throw new ApiError(message ?? `Loading Home failed (HTTP ${response.status}).`, response.status, code);
    }
    return data;
  },
  meta: { persist: true },
  refetchInterval: 60_000,
});

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

const stateOf = (s: Glance['revenue']['state'] | undefined, loading: boolean) => (loading ? 'loading' : s === 'not_set_up' ? 'unconfigured' : s === 'error' ? 'error' : 'ready');

export function PhoneHome() {
  const q = useQuery(glanceQuery);
  const online = useOnline();
  const g = q.data;
  const loading = q.isPending;
  const failed = !g && !!q.error;

  return (
    <Page data-testid="phone-home" className="gap-3">
      {!online && g ? (
        <p className="m-0 text-cap text-g-muted" data-testid="home-last-updated">
          Last updated {clock(q.dataUpdatedAt)}
        </p>
      ) : null}
      {failed ? <p className="m-0 text-cap text-g-err">{q.error?.message}</p> : null}

      <Card data-testid="glance-revenue" data-state={g?.revenue.state ?? (failed ? 'error' : 'loading')}>
        <CardContent className="grid grid-cols-2 gap-4 py-4">
          <Stat
            label="Revenue today"
            value={g?.revenue.today_cents != null ? formatMoney(g.revenue.today_cents / 100, g.revenue.currency ?? 'USD') : null}
            source="from Stripe"
            state={failed ? 'error' : stateOf(g?.revenue.state, loading)}
            missing="Stripe"
            setupHref={setupHrefFor('stripe', { returnTo: '/' })}
          />
          <Stat
            label="This month"
            value={g?.revenue.month_cents != null ? formatMoney(g.revenue.month_cents / 100, g.revenue.currency ?? 'USD') : null}
            source="from Stripe"
            state={failed ? 'error' : stateOf(g?.revenue.state, loading)}
            missing="Stripe"
            setupHref={setupHrefFor('stripe', { returnTo: '/' })}
          />
        </CardContent>
      </Card>

      <Card data-testid="glance-needs-you">
        <CardHeader className="pb-0">
          <CardTitle>Needs you</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col py-2">
          <NeedRow to="/approvals" label="Approvals waiting" value={g ? g.needs_you.approvals : null} loading={loading} testid="needs-approvals" />
          <NeedRow to="/studio" label="Edits to review" value={g ? g.needs_you.reviews : null} loading={loading} testid="needs-reviews" />
          <NeedRow to="/agents" label="Agent runs that failed today" value={g ? g.needs_you.failed_runs : null} loading={loading} testid="needs-failed" />
        </CardContent>
      </Card>

      <PushCard />

      <Card data-testid="glance-usage" data-state={g?.usage.state ?? (failed ? 'error' : 'loading')}>
        <CardContent className="flex flex-col gap-3 py-4">
          <div className="grid grid-cols-2 gap-4">
            <Stat
              label="Usage today"
              value={g?.usage.today_tokens != null ? formatCompact(g.usage.today_tokens) : null}
              unit={g?.usage.today_tokens != null ? 'tokens' : undefined}
              source="from your transcripts"
              state={failed ? 'error' : stateOf(g?.usage.state, loading)}
              missing="usage sources"
              setupHref="/usage"
            />
            <Stat
              label="Model cost today"
              value={g?.usage.today_cost_cents != null ? formatMoney(g.usage.today_cost_cents / 100, 'USD', { maximumFractionDigits: 2 }) : null}
              source="from the usage ledger"
              state={failed ? 'error' : stateOf(g?.usage.state, loading)}
              setupHref="/usage"
            />
          </div>
          {g && g.usage.state === 'ok' ? <TickStrip label="Tokens, last 7 days" values={g.usage.week} marked={6} height={32} /> : <div className="h-8" aria-hidden />}
        </CardContent>
      </Card>

      <Card data-testid="glance-compute" data-state={g?.compute.state ?? (failed ? 'error' : 'loading')}>
        <CardContent className="flex flex-col gap-2 py-4">
          <div className="grid grid-cols-2 gap-4">
            <Stat label="Compute running" value={g?.compute.state === 'ok' ? g.compute.running : null} source="from MIOSA and your Macs" state={failed ? 'error' : stateOf(g?.compute.state, loading)} setupHref={setupHrefFor('miosa', { returnTo: '/' })} />
            <Stat
              label="Burn now"
              value={g?.compute.state === 'ok' && g.compute.burn_cents_per_hour != null ? formatMoney(g.compute.burn_cents_per_hour / 100, 'USD', { maximumFractionDigits: 2 }) : null}
              unit={g?.compute.state === 'ok' && g.compute.burn_cents_per_hour != null ? '/ hr' : undefined}
              source={g && g.compute.unknown_rate_count > 0 ? `${g.compute.unknown_rate_count} rate not given` : 'from machine rates'}
              state={failed ? 'error' : stateOf(g?.compute.state, loading)}
              setupHref={setupHrefFor('miosa', { returnTo: '/' })}
            />
          </div>
          <NeedRow to="/compute" label="See machines" value={null} loading={false} testid="glance-compute-open" bare />
        </CardContent>
      </Card>
    </Page>
  );
}

function NeedRow({ to, label, value, loading, testid, bare }: { to: string; label: string; value: number | null; loading: boolean; testid: string; bare?: boolean }) {
  return (
    <Link to={to} className="flex min-h-12 items-center gap-3 rounded-input px-1 outline-none focus-visible:glass-focus" data-testid={testid}>
      <span className="flex-1 text-body text-g-ink">{label}</span>
      {bare ? null : loading ? <Skeleton className="h-5 w-8" /> : <span className="text-[20px] font-light tabular-nums text-g-ink">{value ?? '—'}</span>}
      <ChevronRight className="size-4 text-g-muted" aria-hidden />
    </Link>
  );
}

function dismissed(): boolean {
  try {
    return localStorage.getItem(PUSH_CARD_KEY) === '1';
  } catch {
    return false;
  }
}

/** "Get approvals as notifications": once, when push is available and not yet on for this phone. */
function PushCard() {
  const key = useQuery(vapidKeyQuery);
  const [state, setState] = React.useState<PushState | null>(null);
  const [hidden, setHidden] = React.useState(dismissed);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!key.data) return;
    let live = true;
    void currentPushState().then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [key.data]);
  if (hidden || !key.data || state === null || state === 'on' || state === 'unsupported') return null;
  const hide = () => {
    try {
      localStorage.setItem(PUSH_CARD_KEY, '1');
    } catch {
      /* storage unavailable */
    }
    setHidden(true);
  };
  return (
    <Card data-testid="home-push-card">
      <CardContent className="flex flex-col gap-3 py-4">
        <div className="flex items-start gap-3">
          <BellRing className="mt-0.5 size-5 flex-none text-g-accent-ink" aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="m-0 text-body text-g-ink">Get approvals as notifications</p>
            <p className="m-0 text-cap text-g-muted">{state === 'needs-home-screen' || state === 'denied' ? PUSH_LINES[state] : 'An approval asked for on your Mac arrives here, with its cost.'}</p>
          </div>
          <Button variant="ghost" size="icon-lg" className="size-11 flex-none" aria-label="Not now" onClick={hide}>
            <X className="size-4" />
          </Button>
        </div>
        {state === 'off' ? (
          <Button
            variant="primary"
            className="min-h-12 w-full"
            disabled={busy}
            data-testid="home-push-on"
            onClick={async () => {
              setBusy(true);
              try {
                const s = await turnOnPush(key.data as string);
                setState(s);
                if (s === 'on') {
                  toast.success(PUSH_LINES.on);
                  hide();
                }
              } catch (err) {
                toast.error("Couldn't turn notifications on", { description: err instanceof Error ? err.message : String(err) });
              } finally {
                setBusy(false);
              }
            }}
          >
            Turn on for this phone
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
