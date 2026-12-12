import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { BarChart } from '@/components/ui/bar-chart';
import { Card } from '@/components/ui/card';
import { FunnelStep } from '@/components/ui/funnel-step';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { LineChart } from '@/components/ui/line-chart';
import { Treemap } from '@/components/ui/treemap';
import { Stat } from '@/components/ui/stat';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { SectionHeader, Small } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { FunnelError, TRAKYO_SLUG, attributionQuery, leadsQuery, type Attribution, type ContentItem } from './api';
import { useFunnelParams, useSources } from './frame';
import { ATTRIBUTION_PERIODS, PERIOD_LABEL, cashSteps, count, money, rateText, type FunnelSearch } from './model';
import { CardStateNote, FailedState, LoadingBlock, RateLimited, TableStateRow, errorState } from './states';
import { LeadSheet } from './journey-sheet';

const METRICS = [
  { key: 'clicks', label: 'Clicks' },
  { key: 'visits', label: 'Visits' },
  { key: 'forms', label: 'Forms' },
  { key: 'bookings', label: 'Bookings' },
  { key: 'revenue', label: 'Revenue' },
] as const;

function Controls() {
  const { params, set } = useFunnelParams();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup size="sm" value={[params.period]} onValueChange={(v) => v[0] && set({ period: v[0] as FunnelSearch['period'] })} aria-label="Attribution period">
        {ATTRIBUTION_PERIODS.map((p) => (
          <ToggleGroupItem key={p} value={p}>
            {PERIOD_LABEL[p]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <ToggleGroup size="sm" value={[params.touch]} onValueChange={(v) => v[0] && set({ touch: v[0] as FunnelSearch['touch'] })} aria-label="Attribution model">
        <ToggleGroupItem value="first" data-testid="funnel-touch-first">
          First touch
        </ToggleGroupItem>
        <ToggleGroupItem value="last" data-testid="funnel-touch-last">
          Last touch
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}

function Leaderboard({ a, pinned, onPin }: { a: Attribution; pinned?: string; onPin: (key: string | undefined) => void }) {
  return (
    <Table data-testid="funnel-leaderboard">
      <TableCaption hidden>Content by revenue under {a.touch} touch</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Content</TableHead>
          <TableHead>Channel</TableHead>
          <TableHead numeric>Clicks</TableHead>
          <TableHead numeric>Visits</TableHead>
          <TableHead numeric>Forms</TableHead>
          <TableHead numeric>Bookings</TableHead>
          <TableHead numeric>Booked</TableHead>
          <TableHead numeric>Revenue ({a.touch === 'first' ? 'first' : 'last'} touch)</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {a.meta.state === 'not_configured' ? (
          <TableStateRow colSpan={8} meta={a.meta} slugs={[TRAKYO_SLUG]} sentence="No content tracked yet. Connect Trakyo and it ranks itself here." />
        ) : a.leaderboard.length === 0 ? (
          <TableStateRow colSpan={8} sentence="No content earned clicks in this period." />
        ) : null}
        {a.leaderboard.map((c: ContentItem) => (
          <TableRow
            key={c.key}
            interactive
            selected={pinned === c.key}
            data-testid="funnel-leaderboard-row"
            data-key={c.key}
            onClick={() => onPin(pinned === c.key ? undefined : c.key)}
          >
            <TableCell>{c.name}</TableCell>
            <TableCell>{c.channel}</TableCell>
            <TableCell numeric>{count(c.clicks)}</TableCell>
            <TableCell numeric>{count(c.visits)}</TableCell>
            <TableCell numeric>{count(c.forms)}</TableCell>
            <TableCell numeric>{count(c.bookings)}</TableCell>
            <TableCell numeric>{c.forms === 0 ? 'No forms' : rateText(c.rates.booking)}</TableCell>
            <TableCell numeric>{money(c.revenue, a.currency)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** A region's Trakyo note: Not configured with Set up, inside the region (W11-13). */
function TrakyoNote({ a, sentence }: { a: Attribution; sentence: string }) {
  return <CardStateNote meta={a.meta} slugs={[TRAKYO_SLUG]} sentence={sentence} />;
}

function AttributionView({ a }: { a: Attribution }) {
  const { params, set } = useFunnelParams();
  const [metric, setMetric] = React.useState<(typeof METRICS)[number]['key']>('clicks');
  const notSet = a.meta.state === 'not_configured';
  const leads = useQuery({ ...leadsQuery(params.sample), enabled: !notSet });
  const source = a.sample ? 'Sample data' : notSet ? 'Trakyo, not set up' : 'Trakyo, read live';
  const series = a.timeseries.metrics[metric] ?? [];
  const dash = (r: Attribution['headline']['dollars_per_click'], kind?: 'money' | 'days') => (notSet ? null : rateText(r, kind, a.currency));
  useScreenContext({
    title: 'Funnel attribution',
    summary: notSet
      ? 'Trakyo is not set up, so attribution has nothing to read.'
      : `${a.period}, ${a.touch} touch. Top content: ${a.leaderboard.slice(0, 3).map((c) => `${c.name} ${money(c.revenue, a.currency)}`).join('; ')}.${a.sample ? ' Sample data.' : ''}`,
    selectedIds: params.content ? [params.content] : [],
  });
  const depends = TRAKYO_SLUG;
  return (
    <div className="flex flex-col gap-5" data-testid="funnel-attribution" data-state={a.meta.state}>
      {a.no_clicks && !notSet ? <Small data-testid="funnel-no-clicks">No clicks in this period.</Small> : null}
      <section className="grid gap-4 sm:grid-cols-3" aria-label="Headline" data-testid="funnel-headline" data-layout="funnel.attribution.stats" data-depends={depends}>
        <Stat variant="card" label="Dollars per click" value={dash(a.headline.dollars_per_click, 'money')} source={source} />
        <Stat variant="card" label="Days to book" value={dash(a.headline.days_to_book, 'days')} source={source} />
        <Stat variant="card" label="Days to close" value={dash(a.headline.days_to_close, 'days')} source={source} data-testid="funnel-days-to-close" />
        {notSet ? (
          <div className="sm:col-span-3">
            <TrakyoNote a={a} sentence="Key Trakyo to see which content makes the money. Attribution reads it live." />
          </div>
        ) : null}
      </section>
      <section className="grid gap-4 lg:grid-cols-2">
        <Card className="flex flex-col gap-3 p-4" data-testid="funnel-content-to-cash" data-layout="funnel.attribution.cash" data-depends={depends}>
          <SectionHeader as="h3" size={22} title="Content to cash" caption="Clicks to revenue, with the rate between each step." />
          {notSet ? (
            <>
              <FunnelStep label="Content to cash" stages={METRICS.map((m) => ({ id: m.key, label: m.label, count: null }))} state="unconfigured" />
              <TrakyoNote a={a} sentence="Connect Trakyo to follow clicks through to revenue." />
            </>
          ) : (
            <FunnelStep label="Content to cash" stages={cashSteps(a)} />
          )}
        </Card>
        <Card className="flex flex-col gap-3 p-4" data-testid="funnel-content-share" data-layout="funnel.attribution.share" data-depends={depends}>
          <SectionHeader as="h3" size={22} title="Content share" caption={notSet ? 'Revenue share of the top content items.' : `Revenue share of the top 7, then ${a.content.find((c) => c.remainder)?.name ?? 'nothing else'}. Click one to pin it.`} />
          <Treemap
            label="Revenue share by content"
            blocks={a.content.map((c) => ({ id: c.key, label: c.name, value: c.revenue, sub: money(c.revenue, a.currency), rest: c.remainder }))}
            format={(v) => money(v, a.currency)}
            selected={params.content ?? null}
            onSelect={(b) => {
              if (b.rest) return;
              set({ content: params.content === b.id ? undefined : b.id });
            }}
            height={240}
            state={notSet ? 'unconfigured' : undefined}
            emptyText="No revenue in this period."
          />
          {notSet ? <TrakyoNote a={a} sentence="Connect Trakyo to see which content earns the share." /> : null}
        </Card>
      </section>
      <Card className="flex flex-col gap-3 p-4" data-layout="funnel.attribution.leaderboard" data-depends={depends}>
        <SectionHeader as="h3" size={22} title="Leaderboard" caption={`Ranked by ${a.touch} touch revenue. Click a row to pin it.`} />
        <Leaderboard a={a} pinned={params.content} onPin={(k) => set({ content: k })} />
      </Card>
      <section className="grid gap-4 lg:grid-cols-2">
        <Card className="flex flex-col gap-3 p-4" data-testid="funnel-channels" data-layout="funnel.attribution.channels" data-depends={depends}>
          <SectionHeader as="h3" size={22} title="Channels" caption="Revenue by channel, with booked rate and dollars per click." />
          <BarChart
            label="Revenue by channel"
            data={a.channels.map((c) => ({ channel: c.name, revenue: c.revenue }))}
            x="channel"
            series={[{ key: 'revenue', label: 'Revenue' }]}
            height={200}
            yFormat={(v) => money(v, a.currency)}
            state={notSet ? 'unconfigured' : undefined}
          />
          {notSet ? (
            <TrakyoNote a={a} sentence="Connect Trakyo to split revenue by channel." />
          ) : (
            <Table>
              <TableCaption hidden>Channels</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Channel</TableHead>
                  <TableHead numeric>Booked</TableHead>
                  <TableHead numeric>Per click</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {a.channels.map((c) => (
                  <TableRow key={c.key}>
                    <TableCell>{c.name}</TableCell>
                    <TableCell numeric>{rateText(c.booked_rate)}</TableCell>
                    <TableCell numeric>{rateText(c.dollars_per_click, 'money', a.currency)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
        <Card className="flex flex-col gap-3 p-4" data-layout="funnel.attribution.timeseries" data-depends={depends}>
          <SectionHeader as="h3" size={22} title="Over time" caption={a.timeseries.interval === 'week' ? 'Weekly' : 'Daily'} />
          {/* Below the title, not beside it: five metrics don't fit beside it in a half card at the minimum width. */}
          <ToggleGroup size="sm" className="max-w-full flex-wrap self-start" value={[metric]} onValueChange={(v) => v[0] && setMetric(v[0] as typeof metric)} aria-label="Metric">
            {METRICS.map((m) => (
              <ToggleGroupItem key={m.key} value={m.key}>
                {m.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <LineChart
            label={`${metric} over time`}
            data={series.map((v, i) => ({ i: String(i + 1), v }))}
            x="i"
            series={[{ key: 'v', label: METRICS.find((m) => m.key === metric)?.label ?? metric }]}
            height={200}
            state={notSet ? 'unconfigured' : undefined}
          />
          {notSet ? <TrakyoNote a={a} sentence="Connect Trakyo to chart clicks to revenue over time." /> : null}
        </Card>
      </section>
      <Card className="flex flex-col gap-3 p-4" data-testid="funnel-leads" data-layout="funnel.attribution.warmth" data-depends={depends}>
        <SectionHeader as="h3" size={22} title="Leads by warmth" caption="Hot, warm and cold, with the content they touched." />
        {notSet ? (
          <TrakyoNote a={a} sentence="Connect Trakyo to rank leads by warmth." />
        ) : (
          <ItemGroup divided>
            {(leads.data?.items ?? []).map((l) => (
              <Item key={l.id} size="sm" interactive onClick={() => set({ lead: `trakyo:${l.id}` }, { replace: false })} data-testid="funnel-lead" data-lead={l.id}>
                <ItemContent>
                  <ItemTitle>{l.name}</ItemTitle>
                  <ItemDescription>{l.first_touch ? [l.first_touch.source, l.first_touch.name].filter(Boolean).join(': ') : 'No first touch recorded'}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Badge tone={l.warmth === 'hot' ? 'err' : l.warmth === 'warm' ? 'warn' : 'neutral'} variant="outline">
                    {l.warmth ?? 'Warmth not given'}
                  </Badge>
                </ItemActions>
              </Item>
            ))}
            {leads.data && leads.data.items.length === 0 ? <Small>No leads yet.</Small> : null}
          </ItemGroup>
        )}
      </Card>
    </div>
  );
}

/** `/funnel/attribution` (§3.5): every region kept without a Trakyo key (W11-13). */
export function AttributionScreen() {
  const { params, set } = useFunnelParams();
  const q = useQuery({ ...attributionQuery(params.period as '7d' | '30d' | '90d', params.touch, params.sample), placeholderData: (prev) => prev });
  useSources(q.data?.sources ?? (q.error instanceof FunnelError ? q.error.sources : undefined));
  const lead = params.lead?.startsWith('trakyo:') ? params.lead.slice(7) : undefined;
  let body: React.ReactNode;
  if (q.error && !q.data) {
    body =
      errorState(q.error) === 'rate_limited' ? <RateLimited error={q.error as FunnelError} onRetry={() => void q.refetch()} /> : <FailedState error={q.error} />;
  } else if (!q.data) body = <LoadingBlock rows={3} />;
  else body = <AttributionView a={q.data} />;
  return (
    <div className="flex flex-col gap-4">
      <div data-layout="funnel.attribution.controls">
        <Controls />
      </div>
      {body}
      <LeadSheet id={lead} sample={params.sample} onClose={() => set({ lead: undefined })} />
    </div>
  );
}
