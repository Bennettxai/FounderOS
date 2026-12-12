import * as React from 'react';
import './usage.css';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChartContainer, type ChartConfig } from '@/components/ui/chart';
import { Delta } from '@/components/ui/delta';
import { DotNumber } from '@/components/ui/dot-number';
import { DriverBars } from '@/components/ui/driver-bars';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { HeroCard } from '@/components/ui/hero-card';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { RingGauge } from '@/components/ui/ring-gauge';
import { Ruler } from '@/components/ui/ruler';
import { ShareBar } from '@/components/ui/share-bar';
import { Sparkline } from '@/components/ui/sparkline';
import { StackedBar } from '@/components/ui/stacked-bar';
import { Stat } from '@/components/ui/stat';
import { Muted, Small } from '@/components/ui/typography';
import { AgentAvatar } from '@/avatars';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { setupHrefFor } from '@/modules/connections/public';
import { burnSummaryQuery, yearQuery, type BurnSummary, type BurnWindow } from '@/modules/burn/api';
import { ActivityCard } from '@/modules/burn/heatmap';
import { readAgo, short } from '@/modules/burn/model';
import type { BreakdownRow, BudgetStatus, Dim } from './api';
import { bucketLabel, dollars, fmtCents, fmtDollars, fmtMoney, notReported } from './format';
import { NotSetUp, ViewStates } from './frame';
import { atLeast, useBreakdown, useBudgets, useCredits, useLLM, useMyRole, useSeries, useUsageSummary, viewState, type UsageSearch } from './hooks';

/**
 * /usage Overview (W04 §3.4) in GladOS's layout: Activity (the year grid)
 * full width; tokens burned and token burn by plan; burn by lane, by model
 * and the official plan limits; the plans row with FounderOS's metered
 * models as the third card; Compute (MIOSA) and Spend this month; a
 * footnote. Burn is owners' and admins' (W04 §3.6): below admin its regions
 * are left out. Every region keeps its place in every state (master §3.3).
 */

/** Raw reading at Sources checked: where a burn card's Set up goes. */
export const BURN_SETUP = '/usage?raw=sources';

function keyParam(k: string | null | undefined): string {
  return k ?? '~';
}

/** One budget's used against its cap (§3.1, §3.3). */
export function BudgetRuler({ b }: { b: BudgetStatus }) {
  const used = dollars(b.spent.cents);
  return (
    <div className="flex flex-col gap-1" data-testid="usage-budget-ruler">
      <div className="flex flex-wrap items-center gap-2">
        <Small>{b.label}</Small>
        {b.level !== 'ok' ? (
          <Badge tone={b.level === 'over' ? 'err' : 'warn'} size="xs">
            {b.level === 'over' ? 'Over' : 'At its alert level'}
          </Badge>
        ) : null}
        {b.hard_stop ? <Muted>Hard stop</Muted> : null}
      </div>
      <Ruler
        label={b.label}
        value={used}
        max={b.cap_cents / 100}
        limit={(b.cap_cents * b.alert_pct) / 10000}
        format={fmtDollars}
        tone={b.level === 'over' ? 'over' : b.level === 'alert' ? 'warn' : 'accent'}
      />
      {notReported(b.spent) ? <Muted>{notReported(b.spent)}</Muted> : null}
    </div>
  );
}

/** Top spenders: agents with their W05 avatars, computers and people. */
export function TopSpenders({ search }: { search: UsageSearch }) {
  const navigate = useNavigate();
  const dims: Dim[] = ['agent', 'computer', 'person'];
  const qs = [useBreakdown(search, 'agent'), useBreakdown(search, 'computer'), useBreakdown(search, 'person')];
  const rows: (BreakdownRow & { dim: Dim })[] = qs.flatMap((q, i) => (q.data?.rows ?? []).filter((r) => r.key !== null).map((r) => ({ ...r, dim: dims[i]! })));
  rows.sort((a, b) => b.known_cents - a.known_cents || b.unknown_count - a.unknown_count);
  const top = rows.slice(0, 5);
  if (qs.some((q) => q.isLoading)) return <ViewStates state="loading" />;
  if (!top.length) return <Muted>No agent, computer or person has spent yet.</Muted>;
  return (
    <ItemGroup divided data-testid="usage-top">
      {top.map((r) => (
        <Item
          key={`${r.dim}:${r.key}`}
          onClick={() =>
            void navigate({
              to: '/usage/spend/$by/$key',
              params: { by: r.dim, key: keyParam(r.key) },
              search: (s) => s,
            })
          }
        >
          {r.dim === 'agent' && r.key ? (
            <AgentAvatar agent={{ id: r.key, name: r.label }} size="sm" decorative data-agent-id={r.key} />
          ) : (
            <Avatar size="sm">
              <AvatarFallback>{r.label.slice(0, 2).toUpperCase()}</AvatarFallback>
            </Avatar>
          )}
          <ItemContent>
            <ItemTitle>{r.label}</ItemTitle>
            <ItemDescription>{r.dim === 'agent' ? 'Agent' : r.dim === 'computer' ? 'Computer' : 'Person'}</ItemDescription>
          </ItemContent>
          <span className="tabular-nums">{fmtMoney(r)}</span>
        </Item>
      ))}
    </ItemGroup>
  );
}

/** Spend over time by kind (moved from Overview to the top of Spend). */
export function OverTime({ search }: { search: UsageSearch }) {
  const series = useSeries(search, 'kind');
  const keys = series.data?.keys ?? [];
  const data = (series.data?.buckets ?? []).map((b) => ({
    x: bucketLabel(b.start, series.data?.bucket ?? 'day'),
    ...Object.fromEntries(keys.map((k) => [k.key, dollars(b.values[k.key] ?? (k.key in b.values ? null : 0))])),
  }));
  return (
    <StackedBar
      label="Spend per bucket by kind"
      data={data}
      x="x"
      series={keys.map((k) => ({ key: k.key, label: k.label }))}
      yFormat={fmtDollars}
      state={series.isLoading ? 'loading' : series.isError ? 'error' : 'ready'}
      emptyText="No spend in this period"
    />
  );
}

// ---- burn regions ----

/**
 * Token burn's series colours, through its ChartContainer config: each plan its own chart token, so a
 * series never falls back to the palette by its position (kit v1.2.0: without a config, series use the palette).
 */
const TOKEN_BURN_CONFIG = {
  claude: { label: 'Claude Code', color: 'var(--chart-1)' },
  codex: { label: 'Codex', color: 'var(--chart-6)' },
} satisfies ChartConfig;

/** A burn card's not-configured face: the layout stays, the Set up opens Sources checked. */
function BurnNotSet({ what }: { what: string }) {
  return (
    <Empty
      kind="unconfigured"
      inline
      setupHref={BURN_SETUP}
      setupHint={`${what} shows once this Mac's transcripts are read or another machine pushes.`}
      className="flex-1"
      data-testid="burn-not-configured"
    >
      <EmptyHeader>
        <EmptyTitle>No burn recorded yet</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

function HeroBurn({ s, windowLabel }: { s: BurnSummary | undefined; windowLabel: string }) {
  const notSet = s?.state === 'not_configured';
  const total = s && !notSet && s.total !== null ? short(s.total) : null;
  const caption = !s
    ? 'Reading'
    : notSet
      ? 'Not configured'
      : [s.today !== null ? `${short(s.today)} today` : null, `${s.machines} ${s.machines === 1 ? 'machine' : 'machines'} reporting`].filter(Boolean).join(' · ');
  const values = (s?.series ?? []).map((p) => p.burn);
  return (
    <HeroCard
      data-layout="usage.hero"
      data-region="usage.hero"
      data-testid="burn-hero"
      label={`Tokens burned · ${windowLabel}`}
      value={total}
      state={!s ? 'loading' : notSet ? 'unconfigured' : 'ready'}
      setupHref={BURN_SETUP}
      figure={<DotNumber value={total} size={6} label="Tokens burned" />}
      caption={caption}
      strip={!notSet && values.some((v) => v !== null) ? <Sparkline values={values} label={`Tokens burned, ${windowLabel}`} width={400} height={36} /> : undefined}
    />
  );
}

function TokenBurn({ s, windowLabel }: { s: BurnSummary | undefined; windowLabel: string }) {
  const notSet = s?.state === 'not_configured';
  const reported = (s?.plans ?? []).filter((p) => p.reported);
  const data = (s?.by_plan_daily ?? []).map((d) => ({
    x: new Date(`${d.day}T12:00:00Z`).toLocaleDateString('en-US', {
      weekday: 'short',
      timeZone: 'UTC',
      ...(s?.window === '30d' ? { day: 'numeric', month: 'short' } : {}),
    }),
    claude: d.claude,
    codex: d.codex,
  }));
  return (
    <Card data-layout="usage.burn" data-region="usage.burn" className="flex min-w-0 flex-col gap-3" data-testid="burn-token-burn">
      <CardHeader className="p-0">
        <CardTitle>Token burn</CardTitle>
        <CardDescription>{reported.length ? `${reported.map((p) => p.label).join(' + ')} · ${windowLabel}` : `Claude Code and Codex · ${windowLabel}`}</CardDescription>
      </CardHeader>
      {notSet ? (
        <BurnNotSet what="Token burn" />
      ) : (
        <ChartContainer config={TOKEN_BURN_CONFIG} label="Token burn by plan" data-testid="burn-token-burn-chart">
          <StackedBar
            label={`Token burn per day by plan, ${windowLabel}`}
            data={data}
            x="x"
            variant="capsule"
            series={reported.map((p) => ({ key: p.plan, label: p.label }))}
            yFormat={short}
            height={180}
            state={!s ? 'loading' : 'ready'}
            emptyText="No burn in this window."
          />
        </ChartContainer>
      )}
    </Card>
  );
}

function Lanes({ s }: { s: BurnSummary | undefined }) {
  const notSet = s?.state === 'not_configured';
  const rows = (s?.by_lane ?? []).map((l) => ({
    id: l.lane,
    label: l.label,
    value: l.burn,
    display: short(l.burn),
  }));
  return (
    <Card data-layout="usage.volume" data-region="usage.volume" className="flex min-w-0 flex-col gap-3" data-testid="burn-lanes">
      <CardHeader className="p-0">
        <CardTitle>Burn volume</CardTitle>
        <CardDescription>{s?.top_machine ? `By lane, most on ${s.top_machine}` : 'By lane'}</CardDescription>
      </CardHeader>
      {notSet ? (
        <BurnNotSet what="Burn by lane" />
      ) : (
        <>
          <DriverBars
            rows={rows}
            label="Burn by lane"
            format={short}
            labelWidth={128}
            state={!s ? 'loading' : rows.every((r) => r.value === 0) ? 'empty' : 'ready'}
            emptyText="No burn in this window."
          />
          <Muted className="text-cap">Agent board, your Paradev sessions, plain terminals, and crons or headless runs.</Muted>
        </>
      )}
    </Card>
  );
}

function Models({ s, windowLabel }: { s: BurnSummary | undefined; windowLabel: string }) {
  const notSet = s?.state === 'not_configured';
  const rows = (s?.by_model ?? []).slice(0, 6).map((m) => ({
    id: `${m.plan}:${m.model}`,
    label: m.model,
    value: m.burn,
    display: short(m.burn),
  }));
  return (
    <Card data-layout="usage.models" data-region="usage.models" className="flex min-w-0 flex-col gap-3" data-testid="burn-models">
      <CardHeader className="p-0">
        <CardTitle>Burn by model</CardTitle>
        <CardDescription>Subscription tokens from transcripts · {windowLabel}</CardDescription>
      </CardHeader>
      {notSet ? (
        <BurnNotSet what="Burn by model" />
      ) : (
        <DriverBars
          rows={rows}
          label="Burn by model"
          format={short}
          labelWidth={128}
          state={!s ? 'loading' : rows.length ? 'ready' : 'empty'}
          emptyText="No burn in this window."
        />
      )}
    </Card>
  );
}

function windowName(w: string, minutes: number): string {
  if (w === 'weekly') return 'Weekly';
  return minutes % 60 === 0 ? `${minutes / 60}-hour session` : 'Session';
}

function Limits({ s }: { s: BurnSummary | undefined }) {
  const limits = s?.limits ?? [];
  return (
    <Card data-layout="usage.limits" data-region="usage.limits" className="flex min-w-0 flex-col gap-3" data-testid="burn-limits">
      <CardHeader className="p-0">
        <CardTitle>Plan limits</CardTitle>
        <CardDescription>Official gauges only</CardDescription>
      </CardHeader>
      {limits.length ? (
        <div className="flex flex-wrap justify-around gap-4">
          {limits.slice(0, 3).map((l) => (
            <div key={`${l.machine}:${l.plan}:${l.window}`} className="flex flex-col items-center gap-1" data-testid="burn-limit" data-plan={l.plan}>
              <RingGauge
                value={l.used_pct}
                max={100}
                label={`${l.plan === 'codex' ? 'Codex' : 'Claude Code'} ${windowName(l.window, l.window_minutes)}`}
                format={(v) => `${Math.round(v)}%`}
                size={96}
                tone={l.used_pct >= 90 ? 'err' : l.used_pct >= 75 ? 'warn' : 'accent'}
              />
              <Small>{l.plan === 'codex' ? 'Codex' : 'Claude Code'}</Small>
              <Muted className="text-cap">
                {windowName(l.window, l.window_minutes)}
                {l.resets_at ? ` · resets ${new Date(l.resets_at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}
              </Muted>
            </div>
          ))}
        </div>
      ) : (
        <Empty inline className="flex-1" data-testid="burn-limits-none">
          <EmptyHeader>
            <Badge variant="outline">Not reported</Badge>
            <EmptyTitle>No provider reported an official gauge.</EmptyTitle>
            <EmptyDescription>A percentage shows here only when Claude Code or Codex reports one. Burn is measured from transcripts, not against a guessed limit.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </Card>
  );
}

/** "2 machines · updated 2 min ago". */
function planCaption(machines: number, readAt: string | null | undefined): string {
  const ago = readAgo(readAt)
    .replace(/\.$/, '')
    .replace(/^Read /, 'updated ');
  return [`${machines} ${machines === 1 ? 'machine' : 'machines'}`, ago].filter(Boolean).join(' · ');
}

function PlanCard({ p, readAt }: { p: BurnSummary['plans'][number] | undefined; readAt: string | null | undefined }) {
  const label = p?.label ?? 'Plan';
  return (
    <Card className="flex min-w-0 flex-col gap-2" data-testid="burn-plan" data-plan={p?.plan}>
      <CardHeader className="p-0">
        <CardTitle className="flex items-center gap-2">
          <span aria-hidden className="size-2 rounded-full" style={{ background: p ? TOKEN_BURN_CONFIG[p.plan].color : undefined }} />
          {label}
        </CardTitle>
      </CardHeader>
      {p && p.reported ? (
        <>
          <DotNumber value={p.burn === null ? null : short(p.burn)} size={5} label={`${label} tokens`} />
          <Sparkline values={p.sparkline} label={`${label} burn per day`} width={300} height={28} />
          <Muted className="text-cap">{planCaption(p.machines, readAt)}</Muted>
        </>
      ) : (
        <Empty kind="unconfigured" inline setupHref={BURN_SETUP} setupHint={`No machine reported ${label}.`} data-testid="burn-plan-not-reported">
          <EmptyHeader>
            <EmptyTitle>Not reported</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
    </Card>
  );
}

/** The third plan card: FounderOS's own metered model tokens and cost this month (M11 /usage/llm). */
function FounderOSModels({ search }: { search: UsageSearch }) {
  const q = useLLM({ ...search, period: 'month', at: undefined });
  const l = q.data;
  const tokens = l ? l.rows.reduce((a, r) => a + (r.tokens_in ?? 0) + (r.tokens_out ?? 0), 0) : null;
  return (
    <Card className="flex min-w-0 flex-col gap-2" data-testid="burn-plan" data-plan="founderos">
      <CardHeader className="p-0">
        <CardTitle className="flex items-center gap-2">
          <span aria-hidden className="size-2 rounded-full" style={{ background: 'var(--chart-3)' }} />
          FounderOS models
        </CardTitle>
      </CardHeader>
      {q.isError ? (
        <ViewStates state="error" error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <DotNumber
            value={tokens === null ? null : short(tokens)}
            size={5}
            label="FounderOS model tokens this month"
          />
          <Muted className="text-cap" data-testid="burn-founderos-cost">
            {l ? `${fmtMoney(l.total)} this month · metered by FounderOS` : 'Reading the ledger'}
          </Muted>
        </>
      )}
    </Card>
  );
}

function Compute({ search }: { search: UsageSearch }) {
  const credits = useCredits(!!search.sample);
  const series = useSeries({ ...search, period: 'month', at: undefined }, 'kind');
  const cr = credits.data;
  if (credits.isLoading) {
    return (
      <Card data-layout="usage.compute" data-region="usage.compute" className="flex min-w-0 flex-col gap-3">
        <CardHeader className="p-0">
          <CardTitle>Compute (MIOSA)</CardTitle>
        </CardHeader>
        <ViewStates state="loading" />
      </Card>
    );
  }
  const notSet = !cr || cr.state === 'not_set_up';
  const daily = (series.data?.buckets ?? []).map((b) => ({
    x: bucketLabel(b.start, series.data?.bucket ?? 'day'),
    compute: b.values.compute === undefined ? 0 : b.values.compute === null ? null : dollars(b.values.compute),
  }));
  const top = (cr?.by_computer ?? []).slice(0, 3);
  return (
    <Card data-layout="usage.compute" data-region="usage.compute" className="flex min-w-0 flex-col gap-3" data-depends="miosa" data-testid="usage-compute">
      <CardHeader className="p-0">
        <CardTitle>Compute (MIOSA)</CardTitle>
        <CardDescription>Credits used this month</CardDescription>
      </CardHeader>
      {notSet ? (
        <Empty kind="unconfigured" inline setupHref={setupHrefFor('miosa')} setupHint="Credits need FounderOS Compute." className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Not set up</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Used" value={cr.period.compute_credits ?? cr.period.total_credits ?? null} unit="credits" source="from FounderOS Compute" />
            <Stat label="Balance" value={cr.balance_credits} unit="credits" source="from FounderOS Compute, shared" />
            <Stat label="Hours left" value={cr.hours_left === null ? null : Math.round(cr.hours_left)} source="at the current burn" />
          </div>
          <StackedBar
            label="Compute spend per day this month"
            data={daily}
            x="x"
            series={[{ key: 'compute', label: 'Compute' }]}
            yFormat={fmtDollars}
            height={120}
            state={series.isLoading ? 'loading' : series.isError ? 'error' : 'ready'}
            emptyText="No compute this month."
          />
          {top.length ? (
            <ItemGroup divided data-testid="usage-compute-top">
              {top.map((m) => (
                <Item key={m.computer_id ?? m.label} size="sm">
                  <ItemContent>
                    <ItemTitle>{m.label}</ItemTitle>
                  </ItemContent>
                  <span className="tabular-nums">{`${Math.round(m.credits).toLocaleString('en-US')} credits`}</span>
                </Item>
              ))}
            </ItemGroup>
          ) : null}
        </>
      )}
    </Card>
  );
}

function SpendThisMonth({ search }: { search: UsageSearch }) {
  const month = { ...search, period: 'month' as const, at: undefined };
  const sum = useUsageSummary(month);
  const budgets = useBudgets(!!search.sample);
  const s = sum.data;
  const state = viewState(sum);
  const ws = (budgets.data ?? []).find((b) => b.scope_kind === 'workspace');
  return (
    <Card data-layout="usage.spend" data-region="usage.spend" className="flex min-w-0 flex-col gap-4">
      {state !== 'ready' || !s ? (
        <ViewStates state={state} error={sum.error} onRetry={() => void sum.refetch()} />
      ) : (
        <>
          {s.total.cents === null && s.total.unknown_count === 0 && s.by_kind.length === 0 ? <ViewStates state="ready" empty /> : null}
          <HeroCard
            label="Spend this month"
            value={fmtMoney(s.total)}
            caption={`${s.period.label}${s.scope === 'you' ? ', your spend' : ''}`}
            delta={s.total.cents !== null && s.previous.cents !== null ? <Delta cur={s.total.cents} prev={s.previous.cents} money window="vs the month before" /> : undefined}
            figure={
              ws ? (
                <RingGauge
                  label="Workspace budget"
                  value={dollars(ws.spent.cents)}
                  max={ws.cap_cents / 100}
                  reference={(ws.cap_cents * ws.alert_pct) / 10000}
                  format={fmtDollars}
                  scaleCaption={`of ${fmtCents(ws.cap_cents)}`}
                />
              ) : undefined
            }
            data-testid="usage-hero"
          />
          {s.by_kind.some((k) => k.known_cents > 0) ? (
            <ShareBar
              label="Share by kind"
              segments={s.by_kind
                .filter((k) => k.known_cents > 0)
                .map((k) => ({
                  id: k.kind,
                  label: k.label,
                  value: k.known_cents,
                }))}
            />
          ) : null}
          <div className="flex flex-col gap-3" data-testid="usage-at-risk">
            <Small>Budgets at risk</Small>
            {s.budgets_at_risk.length ? s.budgets_at_risk.map((b) => <BudgetRuler key={b.id} b={b} />) : <Muted>No budget is at its alert level.</Muted>}
          </div>
        </>
      )}
    </Card>
  );
}

/** The window the Overview reads: ?window=7d|30d (GladOS's control in the header). */
export function windowOf(search: UsageSearch): BurnWindow {
  return search.window === '30d' ? '30d' : '7d';
}

/** /usage Overview. */
export function OverviewScreen({ search }: { search: UsageSearch }) {
  const role = useMyRole();
  const admin = atLeast(role, 'admin');
  const w = windowOf(search);
  const windowLabel = w === '30d' ? 'last 30 days' : 'last 7 days';
  const year = useQuery({ ...yearQuery, enabled: admin && !search.sample });
  const sum = useQuery({
    ...burnSummaryQuery(w),
    enabled: admin && !search.sample,
  });
  const s = sum.data;
  const plans = s?.plans ?? [];
  return (
    <div className="fos-usage-overview flex min-w-0 flex-col gap-5" data-testid="usage-overview" data-layout-content>
      {admin ? (
        <>
          <ActivityCard
            data-layout="usage.activity"
            data-region="usage.activity"
            year={year.data}
            isError={year.isError}
            onRetry={() => void year.refetch()}
            setupHref={BURN_SETUP}
          />
          <div className="fos-usage-row fos-usage-row--top">
            <HeroBurn s={s} windowLabel={windowLabel} />
            <TokenBurn s={s} windowLabel={windowLabel} />
          </div>
          <div className="fos-usage-row fos-usage-row--mid">
            <Lanes s={s} />
            <Models s={s} windowLabel={windowLabel} />
            <Limits s={s} />
          </div>
          <section className="flex min-w-0 flex-col gap-3" aria-labelledby="usage-plans-title">
            <div>
              <h2 id="usage-plans-title" className="m-0 text-card-title font-medium text-g-ink">
                Plans
              </h2>
              <Muted className="text-cap">
                {s?.top_machine && s.total ? `Most burn on ${s.top_machine}, ${windowLabel}` : 'Claude Code and Codex from transcripts, and the models FounderOS meters'}
              </Muted>
            </div>
            <div className="fos-usage-row fos-usage-row--mid" data-layout="usage.plans" data-region="usage.plans">
              <PlanCard
                p={
                  plans.find((p) => p.plan === 'claude') ??
                  (s
                    ? undefined
                    : {
                        plan: 'claude',
                        label: 'Claude Code',
                        reported: false,
                        burn: null,
                        today: null,
                        machines: 0,
                        sparkline: [],
                      })
                }
                readAt={s?.read_at}
              />
              <PlanCard
                p={
                  plans.find((p) => p.plan === 'codex') ??
                  (s
                    ? undefined
                    : {
                        plan: 'codex',
                        label: 'Codex',
                        reported: false,
                        burn: null,
                        today: null,
                        machines: 0,
                        sparkline: [],
                      })
                }
                readAt={s?.read_at}
              />
              <FounderOSModels search={search} />
            </div>
          </section>
        </>
      ) : null}
      <div className="fos-usage-row fos-usage-row--half">
        <Compute search={search} />
        <SpendThisMonth search={search} />
      </div>
      {admin ? (
        <Muted className="text-cap" data-layout="usage.footnote" data-region="usage.footnote" data-testid="usage-footnote">
          Burn = input + output + cache writes. Cache reads are not counted. Burn is never spend. {readAgo(s?.read_at)}
        </Muted>
      ) : null}
      {search.sample ? null : <NotSetUpLine search={search} />}
    </div>
  );
}

/** The MIOSA line under the page when credits aren't set up (2.0's, kept). */
function NotSetUpLine({ search }: { search: UsageSearch }) {
  const credits = useCredits(!!search.sample);
  return credits.data?.state === 'not_set_up' ? <NotSetUp slug="miosa" what="Credits need FounderOS Compute." /> : null;
}
