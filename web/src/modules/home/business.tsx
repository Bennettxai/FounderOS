import { Badge } from '@/components/ui/badge';
import { Bar } from '@/components/ui/bar';
import { DotNumber } from '@/components/ui/dot-number';
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { HeroCard } from '@/components/ui/hero-card';
import { ShareBar } from '@/components/ui/share-bar';
import { StackedBar } from '@/components/ui/stacked-bar';
import { TickStrip } from '@/components/ui/tick-strip';
import { Muted } from '@/components/ui/typography';
import type { HomePayload, Inbound, KPIs, RevenueSource } from './api';
import { dollars } from './model';
import { SampleBadge } from '@/components/ui/sample-badge';
import { SectionCard, useHome } from './section-card';

/**
 * W04 §3.5: Home shows the business. Revenue YTD and inbound as hero tiles
 * in dot digits, the KPI row, inbound by channel and revenue by source, all
 * from M04 (and M10, M05, the brain for the KPIs). With no CRM or Trakyo
 * each keeps its face: the absent mark, Not configured and a Set up link,
 * never $0 unless M04 reports a real 0.
 */

type Sections = HomePayload['sections'];

/** "$631K": revenue in dot digits, short. */
export function shortDollars(cents: number): string {
  const d = cents / 100;
  const t = (v: number) => {
    const s = v.toFixed(1);
    return s.endsWith('.0') ? s.slice(0, -2) : s;
  };
  if (d >= 1e6) return `$${t(d / 1e6)}M`;
  if (d >= 1e3) return `$${Math.round(d / 1e3)}K`;
  return `$${Math.round(d)}`;
}

const SOURCE_TONE: Record<string, string> = {
  organic: 'var(--chart-1)',
  ads: 'var(--chart-6)',
  crm_inbound: 'var(--chart-3)',
};

function heroState(s: { state: string } | undefined): 'loading' | 'ready' | 'unconfigured' | 'error' {
  if (!s) return 'loading';
  if (s.state === 'not_configured') return 'unconfigured';
  if (s.state === 'error' || s.state === 'timeout') return 'error';
  return 'ready';
}

/** The two hero tiles (home.heroes). */
export function Heroes({ s, loading }: { s: Sections | undefined; loading: boolean }) {
  const { sample } = useHome();
  const badged = (text: string) =>
    sample ? (
      <span className="flex items-center gap-2">
        {text}
        <SampleBadge />
      </span>
    ) : (
      text
    );
  const rev = s?.revenue;
  const inb = s?.inbound;
  if (!loading && !rev && !inb) return null;
  const r = rev?.state === 'ready' ? rev.data : undefined;
  const ytd = r?.ytd_cents ?? null;
  const split = (r?.by_source ?? []).filter((x): x is RevenueSource & { cents: number } => x.cents !== null && x.cents > 0);
  const top = split.length ? [...split].sort((a, b) => b.cents - a.cents)[0] : undefined;
  const i = inb?.state === 'ready' ? inb.data : undefined;
  const count = i ? (i.last_24h ?? i.today) : null;
  const daily = (i?.daily ?? []).map((d) => Object.values(d.by_channel).reduce((a, v) => a + v, 0));
  return (
    <div className="fos-home-heroes" data-layout="home.heroes" data-region="home.heroes">
      {rev || loading ? (
        <HeroCard
          data-section="revenue"
          data-state={rev?.state ?? 'loading'}
          data-depends={rev?.state === 'not_configured' ? rev.setup?.slug : undefined}
          label={badged('Revenue · YTD')}
          value={ytd === null ? null : shortDollars(ytd)}
          state={heroState(rev)}
          setupHref={rev?.setup?.href}
          figure={<DotNumber value={ytd === null ? null : shortDollars(ytd)} size={5} label="Revenue this year" />}
          caption={top && ytd ? `${top.label} · ${Math.round((top.cents / ytd) * 100)}%` : r ? 'From the CRM' : undefined}
          strip={
            split.length ? (
              <ShareBar
                label="Revenue by source"
                segments={split.map((x) => ({
                  id: x.source,
                  label: x.label,
                  value: x.cents,
                  color: SOURCE_TONE[x.source],
                }))}
                showLegend={false}
              />
            ) : undefined
          }
          className="fos-home-card"
        />
      ) : null}
      {inb || loading ? (
        <HeroCard
          data-section="inbound-hero"
          data-state={inb?.state ?? 'loading'}
          data-depends={inb?.state === 'not_configured' ? inb.setup?.slug : undefined}
          label={badged(i?.last_24h != null ? 'Inbound · 24h' : 'Inbound · today')}
          value={count}
          state={heroState(inb)}
          setupHref={inb?.setup?.href}
          figure={<DotNumber value={count} size={5} label="Inbound" />}
          caption={i ? `${i.channels.length} ${i.channels.length === 1 ? 'channel' : 'channels'}` : undefined}
          strip={daily.length ? <TickStrip label="New inbound per day, last 14 days" values={daily} marked={daily.length - 1} height={24} /> : undefined}
          className="fos-home-card"
        />
      ) : null}
    </div>
  );
}

function kpi(v: number | null | undefined): number | null {
  return v === undefined ? null : v;
}

/** The four dot-digit KPIs with pill captions (home.kpis). */
export function Kpis({ section }: { section: Sections['kpis'] | undefined }) {
  const d: KPIs | undefined = section?.data;
  const items = [
    {
      id: 'connections',
      value: kpi(d?.connections_live),
      caption: d?.connections_total != null ? `of ${d.connections_total} systems` : 'systems',
    },
    {
      id: 'agents',
      value: kpi(d?.agents_live),
      caption: d?.agents_total != null ? `of ${d.agents_total} agents live` : 'agents live',
    },
    { id: 'runs', value: kpi(d?.runs_7d), caption: 'runs · 7d' },
    { id: 'pages', value: kpi(d?.brain_pages), caption: 'brain pages' },
  ];
  return (
    <div className="fos-home-kpis" data-layout="home.kpis" data-region="home.kpis" data-section="kpis" data-state={section?.state ?? 'loading'}>
      {items.map((it) => (
        <div key={it.id} className="flex min-w-0 flex-col items-start gap-1.5" data-kpi={it.id}>
          <DotNumber value={section ? it.value : null} size={4} label={it.caption} />
          <Badge variant="outline" size="xs">
            {it.caption}
          </Badge>
        </div>
      ))}
    </div>
  );
}

const CHANNEL_LABEL: Record<string, string> = {
  instagram: 'Instagram',
  youtube: 'YouTube',
  email: 'Email',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
  x: 'X',
  organic: 'Organic',
  ads: 'Ads',
};
const label = (c: string) => CHANNEL_LABEL[c] ?? c.charAt(0).toUpperCase() + c.slice(1);

/** Inbound: stacked daily bars by channel for 14 days (home.inbound). */
export function InboundCard({ section }: { section: Sections['inbound'] | undefined }) {
  const d: Inbound | undefined = section?.data;
  const total = (d?.daily ?? []).reduce((a, day) => a + Object.values(day.by_channel).reduce((x, v) => x + v, 0), 0);
  const data = (d?.daily ?? []).map((day) => ({
    x: new Date(`${day.day}T12:00:00Z`).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }),
    ...Object.fromEntries((d?.channels ?? []).map((c) => [c, day.by_channel[c] ?? 0])),
  }));
  return (
    <SectionCard
      name="inbound"
      title="Inbound"
      section={section}
      description={d ? `14 days · ${total} new` : undefined}
      className="fos-home-inbound"
      data-layout="home.inbound"
      data-region="home.inbound"
      data-depends={section?.state === 'not_configured' ? section.setup?.slug : undefined}
    >
      {section?.state === 'not_configured' ? (
        <Empty kind="unconfigured" inline setupHref={section.setup?.href} setupHint="Inbound needs a CRM (Attio or GoHighLevel).">
          <EmptyHeader>
            <EmptyTitle>No inbound history yet</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <StackedBar
          label="New inbound per day by channel"
          data={data}
          x="x"
          series={(d?.channels ?? []).map((c) => ({ key: c, label: label(c) }))}
          height={170}
          state={total === 0 ? 'empty' : 'ready'}
          emptyText="No inbound in 14 days."
        />
      )}
    </SectionCard>
  );
}

/** Revenue YTD by source: numbers plus soft rounded bars (home.by-category). */
export function ByCategoryCard({ section }: { section: Sections['by_category'] | undefined }) {
  const rows = section?.data?.rows ?? [];
  const max = Math.max(1, ...rows.map((r) => r.cents ?? 0));
  return (
    <SectionCard
      name="by_category"
      title="Revenue by source"
      section={section}
      description="This year"
      className="fos-home-bycat"
      data-layout="home.by-category"
      data-region="home.by-category"
      data-depends={section?.state === 'not_configured' ? section.setup?.slug : undefined}
    >
      {section?.state === 'not_configured' ? (
        <Empty kind="unconfigured" inline setupHref={section.setup?.href} setupHint="Revenue needs a CRM or Trakyo.">
          <EmptyHeader>
            <EmptyTitle>No revenue source yet</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((r) => (
            <div key={r.source} className="flex flex-col gap-1" data-source={r.source}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-body text-g-ink">{r.label}</span>
                {r.cents === null ? <Muted className="text-cap">Not reported</Muted> : <span className="tabular-nums text-body text-g-ink">{dollars(r.cents)}</span>}
              </div>
              <Bar label={`${r.label} revenue`} value={r.cents === null ? null : r.cents} max={max} showLabel={false} size="sm" />
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}
