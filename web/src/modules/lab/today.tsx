import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Ask } from '@/components/ui/ask';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { DotCloud } from '@/components/ui/dot-cloud';
import { DotNumber } from '@/components/ui/dot-number';
import { FunnelStep } from '@/components/ui/funnel-step';
import { HeroCard } from '@/components/ui/hero-card';
import { InlineCitation } from '@/components/ui/inline-citation';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Sparkline } from '@/components/ui/sparkline';
import { Stat } from '@/components/ui/stat';
import { Suggestion, Suggestions } from '@/components/ui/suggestion';
import { TimelineStrip } from '@/components/ui/timeline-strip';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, P } from '@/components/ui/typography';
import { setupHrefFor } from '@/modules/connections/public';
import { askQuery, type LabError, type PostCard, type TodayView } from './api';
import { LabPage, NumText } from './common';
import { useLab } from './frame';
import { LabLink, useLabNav } from './nav';
import { pageFilters, type LabSearch } from './search';
import { notConfigured, NotConfiguredNote } from './sections';
import { BreakoutsCard, NetworkCard } from './widgets/cards';

export const toneOf = (t: string | null | undefined) => (t === 'up' ? 'ok' : t === 'down' ? 'err' : 'neutral') as 'ok' | 'err' | 'neutral';

/** A post tile: 9:16 thumb, the ratio text, the read state, a growth sparkline. */
export function PostTile({ p }: { p: PostCard }) {
  return (
    <LabLink patch={{ post: p.id }} data-testid="post-tile" className="block">
      <Card padding="sm" className="h-full">
        <AspectRatio ratio={9 / 16} className="max-h-32 overflow-hidden rounded-md">
          {p.thumb_url ? <img src={p.thumb_url} alt="" className="size-full object-cover" /> : null}
        </AspectRatio>
        <div className="flex flex-col gap-1 pt-2">
          <NumText num={p.ratio} data-testid="post-ratio" className="text-body tabular-nums text-g-ink" />
          <span className="truncate text-cap text-g-muted">{p.creator}</span>
          <Badge size="xs">{p.read_state}</Badge>
          {p.spark.length > 1 ? <Sparkline values={p.spark} label={`Views of ${p.creator}'s post by read`} width={96} height={20} /> : null}
        </div>
      </Card>
    </LabLink>
  );
}

type Hero = TodayView['hero_a'] | TodayView['hero_b'];
const CLOUD_TAG: Record<string, { prev: string; cur: string }> = { a: { prev: 'last 30d', cur: 'this 30d' }, b: { prev: 'last wk', cur: 'this wk' } };

/** The two clouds under a hero (last period, this period) with the figure's n (W10-03). */
function Clouds({ h, which }: { h: Hero; which: 'a' | 'b' }) {
  if (!h.clouds.length) return null;
  return (
    <div className="flex items-end justify-between gap-3" data-testid={`hero-${which}-clouds`}>
      {h.clouds.map((c) => (
        <div key={c.id} className="flex min-w-0 flex-col gap-1.5">
          <DotCloud total={c.total} lit={c.lit} label={c.label} dot={3} />
          <span className="text-faint text-g-muted">{CLOUD_TAG[which]![c.id as 'prev' | 'cur']}</span>
        </div>
      ))}
      {h.value.n != null ? <span className="text-faint text-g-muted">{`n ${h.value.n}`}</span> : null}
    </div>
  );
}

function HeroFigure({ h, which, slug }: { h: Hero; which: 'a' | 'b'; slug: string | null }) {
  const testid = `hero-${which}`;
  if (slug) return <HeroCard data-testid={testid} data-depends={slug} label={h.label} value={null} state="unconfigured" setupHref={setupHrefFor(slug)} />;
  const sub = 'sub' in h ? h.sub : null;
  return (
    <HeroCard
      data-testid={testid}
      data-depends="apify"
      label={h.label}
      value={null}
      figure={h.value.value === null ? <NumText num={h.value} data-testid={`${testid}-text`} className="text-body text-g-muted" /> : <DotNumber value={h.value.text} label={h.value.text} />}
      caption={
        h.value.value === null ? (
          sub
        ) : (
          <>
            {sub}
            <span className="sr-only" data-testid={`${testid}-text`}>
              {h.value.text}
            </span>
          </>
        )
      }
      delta={
        h.delta ? (
          <Badge data-testid={`${testid}-delta`} variant="outline" tone={toneOf(h.tone)}>
            {h.delta.text}
          </Badge>
        ) : null
      }
      strip={<Clouds h={h} which={which} />}
    />
  );
}

/** "‹ All platforms ›": the platform pager under the hero pair (W10-03). */
function Pager({ v }: { v: TodayView }) {
  const { go } = useLabNav();
  const list: (string | null)[] = [null, ...v.platforms];
  const at = Math.max(0, list.indexOf(v.platform));
  const step = (d: number) => go({ platform: list[(at + d + list.length) % list.length] ?? undefined }, { replace: true });
  return (
    <div className="lab-pager" data-testid="platform-pager">
      <Button variant="ghost" size="sm" aria-label="Previous platform" disabled={list.length < 2} onClick={() => step(-1)}>
        <ChevronLeft className="size-4" />
      </Button>
      <span className="min-w-28 text-center text-cap text-g-ink" data-testid="platform-label">
        {v.platform_label}
      </span>
      <Button variant="ghost" size="sm" aria-label="Next platform" disabled={list.length < 2} onClick={() => step(1)}>
        <ChevronRight className="size-4" />
      </Button>
    </div>
  );
}

/** The signature row (W10-02): the hero pair, the creator network and the breakouts chart. */
function SignatureRow({ v }: { v: TodayView | null }) {
  return (
    <div data-layout="lab-today.signature">
      <section data-layout="lab-top.band" className="lab-sig" aria-label="Today at a glance">
        <div className="lab-sig-row">
          <div data-layout="lab-top.heroes" className="lab-sig-heroes" data-testid="hero-pair">
            {v ? (
              <>
                <div className="lab-hero-pair">
                  <HeroFigure h={v.hero_a} which="a" slug={notConfigured(v, 'hero_a')} />
                  <HeroFigure h={v.hero_b} which="b" slug={notConfigured(v, 'hero_b')} />
                </div>
                <Pager v={v} />
              </>
            ) : (
              <div className="lab-hero-pair" data-state="loading">
                <Skeleton shape="card" className="h-[274px]" />
                <Skeleton shape="card" className="h-[274px]" />
              </div>
            )}
          </div>
          <div data-layout="lab-top.widgets" className="lab-sig-widgets">
            <NetworkCard v={v?.hero_graphs.network ?? null} loading={!v} ncSlug={v ? notConfigured(v, 'network') : null} />
            <BreakoutsCard v={v?.hero_graphs.chart ?? null} loading={!v} ncSlug={v ? notConfigured(v, 'chart') : null} />
          </div>
        </div>
      </section>
    </div>
  );
}

/** "Setup: {n} of {total} done" until the first-run checklist is done (W10-14). */
function SetupBar({ bar }: { bar: NonNullable<TodayView['setup_bar']> }) {
  const { go } = useLabNav();
  return (
    <Card data-layout="lab-today.setup" data-testid="setup-bar" padding="md" className="flex flex-wrap items-center gap-4">
      <span className="text-body text-g-ink">{bar.text}</span>
      <Progress className="min-w-40 flex-1" value={bar.done} max={Math.max(1, bar.total)} label={bar.text} />
      <Button size="sm" variant="outline" data-testid="open-checklist" onClick={() => go({ setup: 'checklist' })}>
        Open the checklist
      </Button>
    </Card>
  );
}

/** Ask the Lab inline (W10-09): the ask box and the deterministic, cited answer; the `?ask=` sheet still opens from the frame. */
function AskInline() {
  const { sample } = useLab();
  const { go } = useLabNav();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const ask = useQuery({ ...askQuery(q, sample ? '1' : undefined), enabled: q.trim().length >= 3 });
  return (
    <div className="flex flex-col gap-3" data-testid="ask-inline">
      <Ask
        label="Ask the Lab"
        placeholder="What broke out this week?"
        value={text}
        onValueChange={setText}
        minChars={3}
        busy={ask.isFetching}
        error={ask.isError ? (ask.error as LabError).message : null}
        onSubmit={(x) => setQ(x.trim())}
        suggestions={
          ask.data ? (
            <Suggestions
              onSelect={(s) => {
                setText(s);
                setQ(s);
              }}
            >
              {ask.data.suggestions.map((s) => (
                <Suggestion key={s} value={s}>
                  {s}
                </Suggestion>
              ))}
            </Suggestions>
          ) : null
        }
      />
      {ask.data ? (
        <div className="flex flex-col gap-2" data-depends="apify">
          <P data-testid="ask-answer">{ask.data.answer}</P>
          <ItemGroup>
            {ask.data.cited.map((c, i) => (
              <Item key={c.post_id} size="sm" data-testid="ask-cited">
                <ItemContent>
                  <ItemTitle>
                    <InlineCitation n={i + 1} onOpen={() => go({ post: c.post_id })} />
                    {`${c.creator}: ${c.ratio_text}`}
                  </ItemTitle>
                  <ItemDescription>{c.caption}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
          <Button variant="link" size="sm" className="self-start" onClick={() => go({ ask: q })}>
            Open in a sheet
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The Brief and Ask band (W10-09): Brief · Ask the Lab, the period at its right. */
function BriefBand({ v }: { v: TodayView }) {
  const { go } = useLabNav();
  const [mode, setMode] = useState<'brief' | 'ask'>('brief');
  const slug = notConfigured(v, 'brief');
  return (
    <Card data-layout="lab-today.brief" id="lab-brief" data-testid="brief" className="lab-band-brief flex flex-col gap-4 scroll-mt-6">
      <div className="lab-band-head">
        <ToggleGroup value={[mode]} onValueChange={(x: string[]) => x[0] && setMode(x[0] as 'brief' | 'ask')} aria-label="Brief or ask">
          <ToggleGroupItem value="brief" data-testid="band-brief">
            Brief
          </ToggleGroupItem>
          <ToggleGroupItem value="ask" data-testid="band-ask">
            Ask the Lab
          </ToggleGroupItem>
        </ToggleGroup>
        <ToggleGroup value={[String(v.period)]} onValueChange={(x: string[]) => x[0] && go({ days: Number(x[0]) as 7 | 30 | 90 }, { replace: true })} aria-label="Period">
          {['7', '30', '90'].map((d) => (
            <ToggleGroupItem key={d} value={d}>{`${d} days`}</ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {mode === 'ask' ? (
        <AskInline />
      ) : slug ? (
        <NotConfiguredNote slug={slug} />
      ) : v.brief && v.brief.lines.length ? (
        <div className="flex flex-col gap-3" data-depends="apify">
          <p className="m-0 text-[19px] leading-snug text-g-ink" data-testid="brief-lead">
            {v.brief.lines[0]}
          </p>
          <ItemGroup>
            {v.brief.lines.slice(1).map((l) => (
              <Item key={l} size="sm" data-testid="brief-line">
                <ItemContent>
                  <ItemTitle className="font-normal">{l}</ItemTitle>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
          {v.brief.cited.length ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-cap text-g-muted" data-testid="brief-cited">
              {v.brief.cited.map((c, i) => (
                <span key={c.post_id}>
                  <InlineCitation n={i + 1} onOpen={() => go({ post: c.post_id })} />
                  {`${c.creator}: ${c.ratio_text}`}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <Muted data-depends="apify">No brief yet. It is written each morning after the first sync.</Muted>
      )}
    </Card>
  );
}

function YourPosts({ v }: { v: TodayView }) {
  const { go } = useLabNav();
  const slug = notConfigured(v, 'your_posts');
  return (
    <Card data-layout="lab-today.posts" data-testid="your-posts" className="lab-band-posts flex flex-col gap-4">
      <div className="lab-band-head">
        <CardTitle>Your posts</CardTitle>
        {!slug && v.your_posts_total > 0 ? (
          <Button size="sm" variant="ghost" data-testid="show-all-posts" onClick={() => go({ mine: 1 }, { to: '/lab/breakouts', closeSheets: true })}>
            {`Show all ${v.your_posts_total}`}
          </Button>
        ) : null}
      </div>
      {slug ? (
        <NotConfiguredNote slug={slug} />
      ) : v.your_posts.length ? (
        <div className="lab-posts" data-depends="apify">
          {v.your_posts.map((p) => (
            <PostTile key={p.id} p={p} />
          ))}
        </div>
      ) : (
        <Muted data-depends="apify">No posts read yet.</Muted>
      )}
    </Card>
  );
}

/** Launch radar (W10-11): always present; 190 px event cards that scroll sideways; empty says so inside the row. */
function LaunchRadar({ v }: { v: TodayView }) {
  const slug = notConfigured(v, 'launches');
  return (
    <Card data-layout="lab-today.launches" data-testid="launch-row" className="lab-band-launches flex flex-col gap-4">
      <CardTitle>Launch radar</CardTitle>
      {slug ? (
        <NotConfiguredNote slug={slug} />
      ) : (
        <ScrollArea orientation="horizontal" data-testid="launch-scroll" className="lab-launch-scroll">
          <div className="lab-launch-row" data-depends="apify">
            {v.launches.map((l) => (
              <LabLink key={l.event_id} patch={{ event: l.event_id }} className="lab-launch block" data-testid="launch-card">
                <Card variant="raised" padding="sm" className="flex h-full flex-col gap-2">
                  <span className="truncate text-body text-g-ink">{l.name}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge size="xs" variant="outline">
                      {l.class_label}
                    </Badge>
                    <span className="text-faint text-g-muted">{`closes in ${l.closes_in}`}</span>
                  </div>
                  <TimelineStrip label={`${l.name}: window ${l.state}`} duration={1} height={8} segments={[{ start: 0, end: l.progress, label: l.state, tone: l.state === 'open' ? 'accent' : 'warn' }]} formatValue={() => l.state} />
                </Card>
              </LabLink>
            ))}
            {v.launches.length === 0 ? (
              <Muted className="py-6" data-testid="no-launches">
                No launch windows open.
              </Muted>
            ) : null}
          </div>
        </ScrollArea>
      )}
    </Card>
  );
}

/** Next to make (W10-12): full-width rows with Write script and the Send to Studio state. */
function NextToMake({ v }: { v: TodayView }) {
  const { go } = useLabNav();
  const slug = notConfigured(v, 'next_to_make');
  return (
    <Card data-layout="lab-today.next" data-testid="next-to-make" className="lab-band-next flex flex-col gap-3">
      <CardTitle>Next to make</CardTitle>
      {slug ? (
        <NotConfiguredNote slug={slug} />
      ) : v.next_to_make.length ? (
        <ItemGroup data-depends="apify">
          {v.next_to_make.map((i) => (
            <Item key={i.idea_id} data-testid="next-row">
              <ItemContent>
                <ItemTitle>{i.title}</ItemTitle>
                <ItemDescription>{[i.window_text, i.grounded].filter(Boolean).join(' · ')}</ItemDescription>
              </ItemContent>
              <ItemActions>
                {i.studio.state === 'sent' && i.studio.studio_idea_id ? (
                  <a href={`/studio/calendar?idea=${encodeURIComponent(i.studio.studio_idea_id)}`} className="text-cap text-g-ink underline underline-offset-[3px]" data-testid="next-studio" data-state="sent">
                    Sent to Studio
                  </a>
                ) : (
                  <Badge size="xs" variant="outline" data-testid="next-studio" data-state={i.studio.state}>
                    {i.studio.state === 'studio_off' ? 'Studio switched off' : i.studio.text}
                  </Badge>
                )}
                <Button size="sm" variant="outline" onClick={() => (i.script_id ? go({ script: i.script_id }) : go({ idea: i.idea_id }, { to: '/lab/ideas', closeSheets: true }))}>
                  {i.script_id ? 'Open script' : 'Write script'}
                </Button>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted data-depends="apify">No open ideas yet.</Muted>
      )}
    </Card>
  );
}

/** Pipeline and Ledger at 1 : 1 (W10-13). */
function PipelineLedger({ v }: { v: TodayView }) {
  const pSlug = notConfigured(v, 'pipeline');
  const lSlug = notConfigured(v, 'ledger');
  const L = v.ledger;
  return (
    <div className="lab-two">
      <Card data-layout="lab-today.pipeline" data-testid="pipeline" className="lab-band-pair flex flex-col gap-3">
        <CardTitle>Pipeline</CardTitle>
        <div data-depends={pSlug ?? 'apify'}>
          <FunnelStep
            label="Pipeline"
            height={96}
            state={pSlug ? 'unconfigured' : 'ready'}
            setupHref={pSlug ? setupHrefFor(pSlug) : undefined}
            stages={v.pipeline.map((s) => ({ id: s.key, label: s.label, count: s.count.value, display: s.count.text, conversion: null, conversionNote: s.conversion ?? undefined }))}
          />
        </div>
      </Card>
      <Card data-layout="lab-today.ledger" data-testid="ledger-card" className="lab-band-pair flex flex-col gap-3">
        <CardTitle>Ledger</CardTitle>
        {lSlug ? (
          <NotConfiguredNote slug={lSlug} />
        ) : (
          <div className="flex flex-wrap items-end gap-8" data-depends="apify">
            <div className="flex flex-col gap-2">
              <span className="text-cap text-g-muted">Predictions this month</span>
              <DotNumber value={L.predictions.value === null ? null : L.predictions.text} label={`Predictions this month: ${L.predictions.text}`} />
            </div>
            <Stat label="Pairwise" value={L.pairwise.value === null ? null : L.pairwise.text} delta={<span className="text-cap text-g-muted">{L.pairwise.n != null ? `n ${L.pairwise.n}` : L.pairwise.text}</span>} source="Content Lab ledger" data-testid="ledger-pairwise" />
            {L.note ? (
              <Muted data-testid="ledger-note" className="pb-1">
                {L.note}
              </Muted>
            ) : null}
          </div>
        )}
        <span className="sr-only" data-testid="ledger-line">
          {v.ledger_line}
        </span>
      </Card>
    </div>
  );
}

/** CR21 on /lab: the chat dock's bar stands down while the creator network card is on screen (lab.css reads these on <html>). */
function useDockStandsDown() {
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-lab-today', '');
    const el = document.querySelector('[data-layout="lab-top.network"]');
    let io: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(([e]) => root.toggleAttribute('data-lab-network-onscreen', e.isIntersecting), { rootMargin: '-56px 0px 0px 0px' });
      io.observe(el);
    }
    return () => {
      io?.disconnect();
      root.removeAttribute('data-lab-today');
      root.removeAttribute('data-lab-network-onscreen');
    };
  }, []);
}

function Today({ v }: { v: TodayView }) {
  useDockStandsDown();
  return (
    <div className="lab-body" data-testid="lab-today">
      <SignatureRow v={v} />
      {v.setup_bar ? <SetupBar bar={v.setup_bar} /> : null}
      <BriefBand v={v} />
      <YourPosts v={v} />
      <LaunchRadar v={v} />
      <NextToMake v={v} />
      <PipelineLedger v={v} />
    </div>
  );
}

/** Today's loading state: the signature row at its final size, so nothing shifts when the view lands. */
function TodaySkeleton() {
  return (
    <div className="lab-body">
      <SignatureRow v={null} />
      <Skeleton shape="card" className="h-40" />
      <Skeleton shape="card" className="h-64" />
    </div>
  );
}

export function TodayScreen({ search }: { search: LabSearch }) {
  return (
    <LabPage name="today" filters={{ ...pageFilters(search, ['platform']), period: search.days === undefined ? undefined : String(search.days) }} title="Content Lab: Today" skeleton={<TodaySkeleton />}>
      {(v) => <Today v={v} />}
    </LabPage>
  );
}
