import * as React from 'react';
import './home.css';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Compass, Eye } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { SampleBadge } from '@/components/ui/sample-badge';
import { Spotlight, type SpotlightStep } from '@/components/ui/spotlight';
import { useScreenContext } from '@/modules/agents/public';
import { homeKeys, homeQuery, prefsQuery, putPrefs, type HideableCard, type HomePayload, type SectionName } from './api';
import { ChecklistCard } from './checklist';
import { ComputersCard } from './computers';
import { DoneTodayCard } from './done-today';
import { useHomeLive } from './invalidation';
import { greeting, screenSummary, tierFor, type Tier } from './model';
import { NeedsYouCard } from './needs-you';
import { OutputsCard } from './outputs';
import { QuickActionsCard } from './quick-actions';
import { HomeContext } from './section-card';
import { SpendCard } from './spend';
import { TeamCard } from './team-map';
import { ByCategoryCard, Heroes, InboundCard, Kpis } from './business';
import { CommandInput } from './command';
import { AudienceCard, BrainCard } from './knowledge';
import { AgentsCard, AgentsLiveCard } from './people';
import { HomeUsageCard } from './usage-card';
import { Badge } from '@/components/ui/badge';

/** The Home container's width (the page box, which the sidebar and the chat dock narrow): measured before paint. */
function useContainerWidth(): [React.RefCallback<HTMLDivElement>, number] {
  const [el, setEl] = React.useState<HTMLDivElement | null>(null);
  const [w, setW] = React.useState(() => (typeof window === 'undefined' ? 1440 : Math.max(320, window.innerWidth - 280)));
  React.useLayoutEffect(() => {
    // The observer reports the first size before paint, then every change.
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => e && setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w];
}

const TOUR: SpotlightStep[] = [
  {
    target: '[data-section="needs_you"]',
    title: 'Needs you',
    body: 'Approvals, blocked tasks and failing computers wait here, most urgent first. Approve or reject right from the card.',
    side: 'right',
  },
  {
    target: '[data-section="team"]',
    title: 'Your team',
    body: 'Departments and agents, with a live dot for each one that is running. Click an agent to open it.',
    side: 'bottom',
  },
  {
    target: '[data-testid="chat-dock-toggle"]',
    title: 'The chat dock',
    body: 'Ask about anything on the screen you are looking at. Cmd J opens it anywhere.',
    side: 'bottom',
  },
  {
    target: 'a[href="/settings"]',
    title: 'Settings',
    body: 'Your workspace, people, models and the setup checklist.',
    side: 'right',
  },
];

function SectionView({ name, payload, tier, onHide }: { name: SectionName; payload: HomePayload | undefined; tier: Tier; onHide: (c: HideableCard) => void }) {
  const s = payload?.sections;
  const loading = !payload;
  // While loading every card shows its skeleton; once loaded an omitted section is not rendered.
  if (!loading && !s?.[name]) return null;
  switch (name) {
    case 'needs_you':
      return <NeedsYouCard section={s?.needs_you} />;
    case 'done_today':
      return <DoneTodayCard section={s?.done_today} />;
    case 'spend':
      return <SpendCard section={s?.spend} />;
    case 'computers':
      return <ComputersCard section={s?.computers} />;
    case 'team':
      return <TeamCard section={s?.team} tier={tier} onHide={() => onHide('team')} />;
    case 'outputs':
      return <OutputsCard section={s?.outputs} onHide={() => onHide('outputs')} />;
    case 'quick_actions':
      return <QuickActionsCard section={s?.quick_actions} onHide={() => onHide('quick_actions')} />;
    case 'checklist':
      return loading ? null : <ChecklistCard section={s?.checklist} />;
    case 'agents':
      return <AgentsCard section={s?.agents} />;
    case 'agents_live':
      return <AgentsLiveCard section={s?.agents_live} />;
    case 'brain':
      return <BrainCard section={s?.brain} />;
    case 'audience':
      return <AudienceCard section={s?.audience} />;
    case 'kpis':
      return <Kpis section={s?.kpis} />;
    case 'inbound':
      return <InboundCard section={s?.inbound} />;
    case 'by_category':
      return <ByCategoryCard section={s?.by_category} />;
    case 'usage':
      return <HomeUsageCard section={s?.usage} />;
    case 'revenue':
      return null; // drawn in the heroes
  }
}

/** A region wrapper for the cards the 2.0 Home already had (data-layout for the W16 record). */
function Region({ id, children }: { id: string; children: React.ReactNode }) {
  if (!children) return null;
  return (
    <div className="fos-home-region" data-layout={id} data-region={id}>
      {children}
    </div>
  );
}

const PILL_TONE: Record<string, 'ok' | 'warn' | 'err' | undefined> = {
  ok: undefined,
  warn: 'warn',
  bad: 'err',
};

/** The header pills (W04 §3.5): health, inbound and agents live, from ready sections only. */
function Pills({ pills }: { pills: HomePayload['status_pills'] }) {
  if (!pills.length) return null;
  return (
    <span className="mt-1 flex flex-wrap items-center gap-2" data-testid="home-pills">
      {pills.map((p) => (
        <Badge key={p.kind} variant="outline" tone={PILL_TONE[p.tone]} data-pill={p.kind}>
          {p.kind === 'health' ? <span aria-hidden className="size-1.5 rounded-full bg-current" /> : null}
          {p.text}
        </Badge>
      ))}
    </span>
  );
}

/** M01 Home, the owner view at / (spec/modules/M01-home.md §3). */
export function HomeScreen({ sample }: { sample: boolean }) {
  const qc = useQueryClient();
  const q = useQuery(homeQuery(sample));
  const prefs = useQuery({ ...prefsQuery, enabled: !sample });
  const payload = q.data;
  useHomeLive(sample, payload);
  const [selected, setSelected] = React.useState<string | null>(null);
  useScreenContext(
    {
      title: 'Home',
      summary: payload ? screenSummary(payload) : undefined,
      selectedIds: selected ? [selected] : [],
    },
    '/',
  );
  const [ref, width] = useContainerWidth();
  const tier = tierFor(width);

  const hidden = prefs.data?.hidden_cards ?? [];
  const setHidden = async (next: HideableCard[]) => {
    const p = await putPrefs({ hidden_cards: next });
    qc.setQueryData(homeKeys.prefs, p);
    await qc.invalidateQueries({ queryKey: homeKeys.payload(false) });
  };
  const onHide = (c: HideableCard) => void setHidden([...new Set([...hidden, c])]);

  // The tour: offered once per user, after the checklist is done (§3.5).
  const [touring, setTouring] = React.useState(false);
  const offered = React.useRef(false);
  const tourDue = !sample && !!payload && !payload.sections.checklist && prefs.isSuccess && prefs.data.tour_done_at === null;
  React.useEffect(() => {
    if (tourDue && !offered.current) {
      offered.current = true;
      setTouring(true);
    }
  }, [tourDue]);
  const finishTour = () => {
    void putPrefs({ tour_done: true })
      .then((p) => qc.setQueryData(homeKeys.prefs, p))
      .catch(() => undefined);
  };

  const ctx = React.useMemo(() => ({ sample, onSelect: setSelected }), [sample]);
  const view = (name: SectionName) => <SectionView key={name} name={name} payload={payload} tier={tier} onHide={onHide} />;
  // The page is still named Home for the shell and screen readers; GladOS's greeting is what shows.
  const title = payload ? (
    <>
      <span className="sr-only">Home: </span>
      {greeting(payload)}
    </>
  ) : (
    'Home'
  );
  const secs = payload?.sections;
  const needsDone = !payload || secs?.needs_you || secs?.done_today;

  return (
    <HomeContext.Provider value={ctx}>
      <Page data-module="home" data-sample={sample ? '' : undefined}>
        <PageHeader
          title={title}
          caption={payload ? <Pills pills={payload.status_pills ?? []} /> : undefined}
          actions={
            <>
              {sample ? <SampleBadge /> : null}
              {!sample && hidden.length ? (
                <Button size="sm" variant="ghost" onClick={() => void setHidden([])} data-testid="home-show-hidden">
                  <Eye aria-hidden /> Show hidden cards
                </Button>
              ) : null}
              {!sample && payload && !payload.sections.checklist ? (
                <Button size="sm" variant="ghost" onClick={() => setTouring(true)}>
                  <Compass aria-hidden /> Tour
                </Button>
              ) : null}
            </>
          }
          data-testid="home-header"
          data-layout="home.header"
          data-region="home.header"
        />
        <PageBody data-layout-content>
          <div ref={ref} className="fos-home" data-tier={tier} data-testid="home-grid">
            {q.isError ? (
              <ErrorLine
                action={
                  <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
                    Retry
                  </Button>
                }
              >
                {q.error.message}
              </ErrorLine>
            ) : (
              <div className="fos-home-grid">
                <div className="fos-home-col" data-col="main" data-layout="home.main" data-region="home.main">
                  <Heroes s={secs} loading={!payload} />
                  {!payload || secs?.kpis ? view('kpis') : null}
                  {!sample ? <CommandInput brain={secs?.brain} /> : null}
                  {needsDone ? (
                    <div className="fos-home-pair" data-layout="home.needs-done" data-region="home.needs-done">
                      {view('needs_you')}
                      {view('done_today')}
                    </div>
                  ) : null}
                  {view('inbound')}
                  {view('by_category')}
                  {view('usage')}
                  <Region id="home.team">{view('team')}</Region>
                  <Region id="home.outputs">{view('outputs')}</Region>
                </div>
                <div className="fos-home-col" data-col="left" data-layout="home.left" data-region="home.left">
                  <Region id="home.checklist">{view('checklist')}</Region>
                  {view('agents')}
                  {view('brain')}
                  {view('audience')}
                </div>
                <div className="fos-home-col" data-col="right" data-layout="home.right" data-region="home.right">
                  {view('agents_live')}
                  <Region id="home.spend">{view('spend')}</Region>
                  <Region id="home.computers">{view('computers')}</Region>
                  <Region id="home.quick-actions">{view('quick_actions')}</Region>
                </div>
              </div>
            )}
          </div>
        </PageBody>
      </Page>
      {!sample ? (
        <Spotlight
          steps={TOUR}
          open={touring}
          onOpenChange={(o) => {
            setTouring(o);
            if (!o) finishTour();
          }}
          onComplete={finishTour}
          labels={{ skip: 'Skip the tour' }}
        />
      ) : null}
    </HomeContext.Provider>
  );
}
