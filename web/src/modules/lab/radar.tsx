import { AreaChart } from '@/components/ui/area-chart';
import { Badge } from '@/components/ui/badge';
import { Card, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DotMatrix } from '@/components/ui/dot-matrix';
import { DotNumber } from '@/components/ui/dot-number';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { Sparkline } from '@/components/ui/sparkline';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TimelineStrip } from '@/components/ui/timeline-strip';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import type { RadarView } from './api';
import { LabPage, NumText } from './common';
import { LabLink, useLabNav } from './nav';
import { pageFilters, type LabSearch } from './search';
import { notConfigured, NotConfiguredNote } from './sections';

const SOURCE_LABEL: Record<string, string> = { hn: 'HN', hf: 'Hugging Face', github: 'GitHub', vendor: 'Vendor', x: 'X', producthunt: 'Product Hunt', tiktok: 'TikTok' };

type SourceView = RadarView['sources'][number];
const STATE_LABEL: Record<SourceView['state'], string> = { live: 'Live', not_set_up: 'Not set up', error: 'Error' };

/** One Radar source: free or on its Apify line, its state, and where to set it up (§3.11). */
function SourceRow({ s }: { s: SourceView }) {
  const slug = s.setup?.startsWith('/') ? s.setup.split('#')[1] : null;
  return (
    <Item size="sm" variant="outline" className="w-[268px] max-w-full" data-testid="radar-source" data-source={s.id} data-state={s.state} data-depends={s.state === 'live' ? undefined : (slug ?? 'contentlab')}>
      <ItemContent>
        <ItemTitle>{s.label}</ItemTitle>
        <ItemDescription>{[s.cost === 'free' ? `Free, ${s.cadence}` : `Priced on ${s.line ?? 'its line'}, ${s.cadence}`, s.last_ok, s.detail].filter(Boolean).join(' · ')}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge size="xs" tone={s.state === 'live' ? 'ok' : s.state === 'error' ? 'err' : 'neutral'} variant={s.state === 'not_set_up' ? 'outline' : 'default'}>
          {STATE_LABEL[s.state]}
        </Badge>
        {s.state !== 'live' && slug ? <SetupLink slug={slug} /> : null}
        {s.state !== 'live' && s.setup === '?setup=sources' ? (
          <LabLink patch={{ setup: 'sources' }} className="text-cap underline" data-testid="source-setup-sources">
            Set up
          </LabLink>
        ) : null}
      </ItemActions>
    </Item>
  );
}

/** A card with its own Not configured state (W10-21). */
function Region({ v, id, layout, testid, title, className, children }: { v: RadarView; id: string; layout: string; testid: string; title: React.ReactNode; className?: string; children: React.ReactNode }) {
  const slug = notConfigured(v, id);
  return (
    <Card data-layout={layout} data-testid={testid} className={['flex min-w-0 flex-col gap-3', className].filter(Boolean).join(' ')}>
      <CardTitle>{title}</CardTitle>
      {slug ? <NotConfiguredNote slug={slug} /> : <div data-depends="apify" className="flex min-w-0 flex-col gap-3">{children}</div>}
    </Card>
  );
}

/** Radar (W10-15, §5.4.1): filters; open windows | launch timeline; ping density | watching; the tide; rising | lead time; the sources line. */
function Radar({ v }: { v: RadarView }) {
  const { go } = useLabNav();
  const setList = (key: 'class' | 'state', vals: string[]) => go({ [key]: vals.length ? vals.join(',') : undefined }, { replace: true });
  return (
    <div className="lab-body" data-testid="lab-radar">
      <div data-layout="lab-radar.filters" className="flex flex-wrap gap-3">
        <ToggleGroup multiple value={v.filters.class} onValueChange={(x: string[]) => setList('class', x)} aria-label="Class">
          <ToggleGroupItem value="spike">Spike</ToggleGroupItem>
          <ToggleGroupItem value="adopted">Adopted</ToggleGroupItem>
          <ToggleGroupItem value="unknown">Not classed</ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup multiple value={v.filters.state} onValueChange={(x: string[]) => setList('state', x)} aria-label="Window">
          <ToggleGroupItem value="open">Open</ToggleGroupItem>
          <ToggleGroupItem value="closing">Closing</ToggleGroupItem>
          <ToggleGroupItem value="closed">Closed</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="lab-one-two">
        <Region v={v} id="open_windows" layout="lab-radar.open" testid="open-windows" title="Open windows">
          <DotNumber value={v.open.count.value === null ? null : v.open.count.text} label={`Open windows: ${v.open.count.text}`} />
          <ItemGroup>
            {v.open.soonest.map((o) => (
              <Item key={o.event_id} size="sm" data-testid="open-window">
                <ItemContent>
                  <ItemTitle>
                    <LabLink patch={{ event: o.event_id }}>{o.name}</LabLink>
                  </ItemTitle>
                  <ItemDescription>{`${o.state === 'closing' ? 'Closing' : 'Open'}, closes in ${o.closes_in}`}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
          {v.open.soonest.length === 0 ? <Muted>No window is open.</Muted> : null}
        </Region>
        <Region v={v} id="timeline" layout="lab-radar.timeline" testid="launch-timeline" title="Launch timeline">
          {v.lanes.map((l) => (
            <div key={l.event_id} data-testid="lane" data-state={l.state} className="flex items-center gap-3">
              <LabLink patch={{ event: l.event_id }} className="w-40 truncate text-body" data-testid="lane-link">
                {l.name}
              </LabLink>
              <TimelineStrip
                className="flex-1"
                label={`${l.name}: window ${l.state}`}
                duration={1}
                segments={[{ start: 0, end: l.progress, label: l.state, tone: l.state === 'open' ? 'accent' : l.state === 'closing' ? 'warn' : 'muted' }]}
                formatValue={() => l.state}
              />
              <Badge size="xs">{l.state}</Badge>
            </div>
          ))}
          {v.lanes.length === 0 ? <Muted>No launches match these filters.</Muted> : null}
        </Region>
      </div>
      <div className="lab-two-one">
        <Region v={v} id="pings" layout="lab-radar.pings" testid="ping-density" title="Ping density">
          {v.pings ? (
            <DotMatrix
              label="Pings per source per day"
              mode="alpha"
              rowLabels={v.pings.sources.map((s) => SOURCE_LABEL[s] ?? s)}
              columns={v.pings.days.map((d, i) => ({ id: d, label: d, cells: v.pings!.cells.map((row) => row[i] ?? null) }))}
            />
          ) : (
            <Muted>Pick a launch to see its pings by source.</Muted>
          )}
        </Region>
        <Region v={v} id="watching" layout="lab-radar.watching" testid="watching-card" title="Watching">
          <Popover>
            <PopoverTrigger render={<Button variant="outline" size="sm" className="self-start" data-testid="watching" />}>
              Watching <NumText num={v.watching_count} />
            </PopoverTrigger>
            <PopoverContent>
              <ItemGroup>
                {v.watching.map((w) => (
                  <Item key={w.event_id} size="sm">
                    <ItemContent>
                      <ItemTitle>{w.name}</ItemTitle>
                      <ItemDescription>{`Seen on ${SOURCE_LABEL[w.source] ?? w.source} only`}</ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
              {v.watching.length === 0 ? <Muted>Nothing seen on a single source.</Muted> : null}
            </PopoverContent>
          </Popover>
          <div className="flex flex-wrap gap-1.5">
            {v.watching.slice(0, 6).map((w) => (
              <Badge key={w.event_id} size="sm" variant="outline">
                {w.name}
              </Badge>
            ))}
          </div>
          <Muted>Launches seen on one source so far. A second source confirms them.</Muted>
        </Region>
      </div>
      <Region v={v} id="tide" layout="lab-radar.tide" testid="topic-tide" title="Topic tide, 12 weeks">
        {v.tide.weeks.length ? (
          <div className="lab-chart-box">
            <AreaChart
            label="Topic volume, 12 weeks"
            x="week"
            stacked
            height={220}
            // Keys are CSS-safe ids: a topic name with spaces made an invalid colour variable (an unfilled black band).
            series={v.tide.series.map((s, k) => ({ key: `t${k}`, label: s.topic }))}
            data={v.tide.weeks.map((w, i) => ({ week: w, ...Object.fromEntries(v.tide.series.map((s, k) => [`t${k}`, s.values[i] ?? null])) }))}
            />
          </div>
        ) : (
          <Muted>Not enough analysed posts for a tide yet.</Muted>
        )}
      </Region>
      <div className="lab-two items-start">
        <Region v={v} id="rising" layout="lab-radar.rising" testid="rising" title="Rising topics">
          <ItemGroup>
            {v.rising.map((r) => (
              <Item key={r.topic} size="sm">
                <ItemContent>
                  <ItemTitle>{r.topic}</ItemTitle>
                  <ItemDescription>
                    <NumText num={r.velocity} /> · <NumText num={r.delta} />
                  </ItemDescription>
                </ItemContent>
                <Badge size="xs" variant="outline" tone={r.trend === 'rising' ? 'accent' : r.trend === 'peaking' ? 'warn' : 'neutral'} data-testid="rising-trend">
                  {r.trend}
                </Badge>
                <Sparkline values={r.spark} label={`${r.topic}, 8 weeks`} width={80} height={20} />
              </Item>
            ))}
          </ItemGroup>
          {v.rising.length === 0 ? <Muted>No topic is moving yet.</Muted> : null}
        </Region>
        <Region v={v} id="lead_time" layout="lab-radar.lead" testid="lead-time" title="Lead-time ledger">
          <Collapsible>
            <CollapsibleTrigger data-testid="lead-time-trigger">Which source sees a launch first</CollapsibleTrigger>
            <CollapsibleContent>
              {v.lead_time.length ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Class</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>Median lead</TableHead>
                      <TableHead>Share leading</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {v.lead_time.map((r) => (
                      <TableRow key={`${r.class}-${r.source}`} data-testid="lead-row">
                        <TableCell>{r.class}</TableCell>
                        <TableCell>{SOURCE_LABEL[r.source] ?? r.source}</TableCell>
                        <TableCell>{r.median_lead}</TableCell>
                        <TableCell>{r.share_leading}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <Muted>Not enough past launches with breakouts to time the sources yet.</Muted>
              )}
            </CollapsibleContent>
          </Collapsible>
        </Region>
      </div>
      <Region v={v} id="sources" layout="lab-radar.sources" testid="radar-sources" title="Sources">
        <div className="flex flex-wrap gap-2">
          {v.sources.map((s) => (
            <SourceRow key={s.id} s={s} />
          ))}
        </div>
      </Region>
    </div>
  );
}

function RadarSkeleton() {
  return (
    <div className="lab-body">
      <Skeleton className="h-9 w-80" />
      <div className="lab-one-two">
        <Skeleton shape="card" className="h-56" />
        <Skeleton shape="card" className="h-56" />
      </div>
      <Skeleton shape="card" className="h-64" />
    </div>
  );
}

export function RadarScreen({ search }: { search: LabSearch }) {
  return (
    <LabPage name="radar" filters={pageFilters(search, ['class', 'state'])} title="Content Lab: Radar" skeleton={<RadarSkeleton />}>
      {(v) => <Radar v={v} />}
    </LabPage>
  );
}
