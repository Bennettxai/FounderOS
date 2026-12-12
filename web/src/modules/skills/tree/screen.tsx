import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { PillNav } from '@/components/ui/pill-nav';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { domainTabs, skillsHierarchy, uniqueSkills } from '@/graph/layout/skills-group';
import { PHONE_W } from '@/graph/layout/skills-radial';
import type { GraphPayload } from '@/graph/types';
import { useScreenContext } from '@/modules/agents/public';
import { useOpenAgentSheet } from '@/modules/agents/sheet';
import { SetupLink } from '@/modules/connections/public';
import { DEFAULT_VIEW_PREFS, OE_SLUG, saveViewPrefs, skillsGraphQuery, skillsKeys, timelineQuery, viewPrefsQuery, type SkillViewPrefs } from '../api';
import { SkillsActions, SkillsPage } from '../frame';
import { STATUS_LABEL, gridGroups, str, tabCounts, treeContext, treeStats, type StatusFilter } from '../model';
import '../skills.css';
import { SkillsSearch, type FilterState } from './filter';
import { SkillsGrid } from './grid';
import { SkillReader } from './reader';
import { dateLabel, type Timeline } from './replay';
import type { ReplayState } from './stage';
import { TreeCard, type TreeCardHandle } from './tree-card';

/** The tree card's height (W07 §6), 360 below 600 px (W07-21). */
export const CARD_H = 540;
export const CARD_H_PHONE = 360;

/** Width of an element, kept current (the card height follows the content width). */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = React.useState(() => (typeof window === 'undefined' ? 1144 : Math.min(1144, window.innerWidth)));
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((e) => setW(e[e.length - 1].contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/** `/skills` (W07): the actual skill tree, growing as skills land, over a browsable grid. */
export function SkillsTreeScreen() {
  const search = useSearch({ from: '/skills/' });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const graph = useQuery(skillsGraphQuery);
  const prefsQ = useQuery(viewPrefsQuery);
  const payload = graph.data ?? null;

  const [query, setQuery] = React.useState('');
  const [tab, setTab] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<StatusFilter>('all');
  const [unused, setUnused] = React.useState(false);
  const [local, setLocal] = React.useState<Partial<SkillViewPrefs>>({});
  const prefs: SkillViewPrefs = { ...DEFAULT_VIEW_PREFS, ...(prefsQ.data ?? {}), ...local };
  const save = useMutation({
    mutationFn: saveViewPrefs,
    onSuccess: (saved) => qc.setQueryData(skillsKeys.viewPrefs, saved),
  });
  const [focusInfo, setFocusInfo] = React.useState<{ domain: string | null; groups: string[] }>({ domain: null, groups: [] });
  const [replay, setReplay] = React.useState<{ playing: boolean; date: string } | null>(null);
  const cardRef = React.useRef<TreeCardHandle>(null);
  const opener = React.useRef<HTMLElement | null>(null);
  const pageRef = React.useRef<HTMLDivElement>(null);
  const width = useWidth(pageRef);
  const phone = width < PHONE_W;

  const openAgent = useOpenAgentSheet();
  const treeCardEl = React.useRef<HTMLElement>(null);

  // CR21 on /skills: the chat dock's bar stands down while the tree card is on screen (skills.css reads these on <html>).
  React.useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-skills-page', '');
    const el = treeCardEl.current;
    let io: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(([e]) => root.toggleAttribute('data-skills-tree-onscreen', e.isIntersecting), { rootMargin: '-56px 0px 0px 0px' });
      io.observe(el);
    }
    return () => {
      io?.disconnect();
      root.removeAttribute('data-skills-page');
      root.removeAttribute('data-skills-tree-onscreen');
    };
  }, []);
  const stats = payload ? treeStats(payload) : null;
  const total = stats?.skills ?? 0;
  const tabs = React.useMemo(() => (payload ? domainTabs(payload) : []), [payload]);
  const filter = { query, domain: tab, status, unused };
  const counts = payload ? tabCounts(payload, filter) : { all: 0, by: new Map<string, number>() };
  // The grid and the screen-reader table render after the tree, in slices React can yield between (no long task on load).
  const listPayload = React.useDeferredValue(payload, null);
  // The grid follows the search, the tab and the filters deferred too: a focus that moves the tab never renders a
  // domain's cards in the same frame as the move (time-sliced, no long task even under a 4x CPU throttle).
  const liveFilter = React.useMemo(() => ({ query, domain: tab, status, unused }), [query, tab, status, unused]);
  const listFilter = React.useDeferredValue(liveFilter);
  const groups = React.useMemo(() => (listPayload ? gridGroups(listPayload, listFilter) : []), [listPayload, listFilter]);
  const readerNode = React.useMemo(() => (payload && search.skill ? (uniqueSkills(payload).find((n) => str(n.data.slug) === search.skill) ?? null) : null), [payload, search.skill]);

  const openSkill = React.useCallback(
    (slug: string, from?: HTMLElement | null) => {
      opener.current = from ?? (document.activeElement as HTMLElement | null);
      void navigate({ to: '/skills', search: (s: Record<string, unknown>) => ({ ...s, skill: slug }) });
    },
    [navigate],
  );
  const closeSkill = React.useCallback(() => {
    void navigate({ to: '/skills', search: (s: Record<string, unknown>) => ({ ...s, skill: undefined }), replace: true });
  }, [navigate]);

  // Esc, below the reader (the sheet closes itself): the isolate, then the focus, then the search text.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('[role="dialog"]') || document.querySelector('[data-testid="skills-reader"]')) return;
      const stage = cardRef.current?.stage();
      if (stage?.back()) {
        e.preventDefault();
        return;
      }
      if (query) {
        setQuery('');
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [query]);

  const loadTimeline = React.useCallback(() => qc.fetchQuery(timelineQuery) as Promise<Timeline>, [qc]);
  // The screen context follows the replay: at once on play, pause and the end; at most every 2 s while it plays
  // (the bar's own readout is what moves at 10 a second, W07 §5.7).
  const lastCtx = React.useRef({ at: 0, playing: false, active: false });
  const onReplay = React.useCallback((s: ReplayState) => {
    const now = performance.now();
    const l = lastCtx.current;
    if (s.active && s.playing && l.active && l.playing && now - l.at < 2000) return;
    lastCtx.current = { at: now, playing: s.playing, active: s.active };
    setReplay(s.active ? { playing: s.playing, date: dateLabel(s.date) } : null);
  }, []);

  const ctx = treeContext({ payload: payload ?? { nodes: [], meta: undefined as unknown as GraphPayload['meta'] }, focusedDomain: focusInfo.domain, focusedGroups: focusInfo.groups, replay, reader: readerNode });
  useScreenContext({
    title: 'Skills tree',
    summary: ctx.summary,
    selectedIds: ctx.selectedIds,
    quickActions: [
      { label: 'Which skills are unused?', prompt: 'Which skills are unused?' },
      ...(readerNode ? [{ label: `Improve ${readerNode.label}`, prompt: `Improve the skill ${str(readerNode.data.slug)}` }] : []),
    ],
  });

  const hierarchy = React.useMemo(() => (listPayload ? skillsHierarchy(listPayload, prefs.group_by) : null), [listPayload, prefs.group_by]);
  const cardState: 'ready' | 'loading' | 'error' | 'empty' = graph.isPending ? 'loading' : graph.error ? 'error' : total === 0 ? 'empty' : 'ready';
  const deepReplay = search.replay === 1 ? (search.t ? Date.parse(search.t) || null : Number.NEGATIVE_INFINITY) : null;

  const onFilter = (f: Partial<FilterState>) => {
    if (f.status) setStatus(f.status);
    if (f.unused !== undefined) setUnused(f.unused);
    const p: Partial<SkillViewPrefs> = {};
    if (f.layout) p.layout = f.layout;
    if (f.groupBy) p.group_by = f.groupBy;
    if (Object.keys(p).length) {
      setLocal((cur) => ({ ...cur, ...p }));
      save.mutate(p);
    }
  };

  const subline = stats ? (
    <span data-testid="skills-subline">
      {stats.skills} skills · {stats.domains} domains · {stats.unused} unused ·{' '}
      {stats.oeNone ? (
        <span data-depends={OE_SLUG} data-testid="skills-not-indexed">
          Not indexed: brain not set up <SetupLink slug={OE_SLUG} label="Set up" />
        </span>
      ) : (
        <>indexed {stats.indexed}</>
      )}
    </span>
  ) : (
    <span data-testid="skills-subline">Every skill your agents can load, where it sits and how the library grew.</span>
  );

  return (
    <SkillsPage view="tree" caption={subline} layout="skills.header">
      <div ref={pageRef} className="flex min-w-0 flex-col" data-testid="skills-tree" data-groupby={prefs.group_by} data-layout-content="">
        <div data-layout="skills.search" className="sk-search" style={{ width: width >= 600 ? 520 : '100%' }}>
          <SkillsSearch
            value={query}
            onValue={setQuery}
            filter={{ layout: prefs.layout, groupBy: prefs.group_by, status, unused }}
            onFilter={onFilter}
          />
        </div>
        <Card ref={treeCardEl} padding="none" className="sk-card" data-layout="skills.tree" data-testid="skills-tree-card" style={{ height: phone ? CARD_H_PHONE : CARD_H }}>
          <TreeCard
            handle={cardRef}
            payload={payload}
            prefs={{ layout: phone ? 'columns' : prefs.layout, groupBy: prefs.group_by }}
            query={query}
            tab={tab}
            onTab={setTab}
            onSelect={(slug) => openSkill(slug, cardRef.current?.stage()?.engine.canvas ?? null)}
            onSeatOpen={(kind, ref) => {
              if (kind === 'agent' && ref) openAgent(ref);
            }}
            onMore={(domain) => setTab(domain)}
            onFocusGroups={(domain, g) => setFocusInfo({ domain, groups: g })}
            loadTimeline={loadTimeline}
            deepReplay={deepReplay}
            onReplay={onReplay}
            height={phone ? CARD_H_PHONE : CARD_H}
            gridSettled={listPayload === payload}
            state={cardState}
            error={
              <ErrorLine
                data-testid="skills-tree-error"
                action={
                  <Button size="sm" variant="ghost" onClick={() => void graph.refetch()}>
                    Retry
                  </Button>
                }
              >
                {graph.error?.message ?? ''}
              </ErrorLine>
            }
          />
        </Card>
        <div data-layout="skills.tabs" className="sk-tabs" data-testid="skills-tabs">
          <PillNav
            label="Skill domains"
            activeId={tab ?? '__all'}
            onSelect={(id) => setTab(id === '__all' ? null : id)}
            items={[{ id: '__all', label: `All ${counts.all}` }, ...tabs.map((t) => ({ id: t.name, label: `${t.name} ${counts.by.get(t.name) ?? 0}` }))]}
          />
        </div>
        <SkillsGrid groups={groups} onOpen={openSkill} empty={cardState === 'empty' ? 'no-skills' : cardState === 'ready' && listPayload && !groups.length ? 'no-match' : 'none'} />
        {hierarchy ? (
          <div className="sk-sr">
            <ScreenReaderTable h={hierarchy} />
          </div>
        ) : null}
      </div>
      <SkillReader slug={search.skill ?? null} node={readerNode} onClose={closeSkill} returnFocus={opener} />
    </SkillsPage>
  );
}

const ScreenReaderTable = React.memo(function ScreenReaderTable({ h }: { h: ReturnType<typeof skillsHierarchy> }) {
  return (
    <Table className="sr-only" data-testid="skills-sr-table">
      <TableCaption>Every node in the Skills tree</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Kind</TableHead>
          <TableHead>Name</TableHead>
          <TableHead>Where</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>Core</TableCell>
          <TableCell>Skills</TableCell>
          <TableCell>{h.caption}</TableCell>
          <TableCell />
        </TableRow>
        {h.seats.map((s) => (
          <React.Fragment key={s.id}>
            <TableRow>
              <TableCell>{h.by === 'domain' ? 'Domain' : h.by === 'department' ? 'Department' : 'Agent'}</TableCell>
              <TableCell>{s.name}</TableCell>
              <TableCell>{s.count} skills</TableCell>
              <TableCell />
            </TableRow>
            {s.groups.map((g) => (
              <React.Fragment key={g.id}>
                <TableRow>
                  <TableCell>Group</TableCell>
                  <TableCell>{g.name}</TableCell>
                  <TableCell>{s.name}</TableCell>
                  <TableCell />
                </TableRow>
                {g.leaves.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell>Skill</TableCell>
                    <TableCell>{l.name}</TableCell>
                    <TableCell>
                      {s.name} / {g.name}
                    </TableCell>
                    <TableCell>{STATUS_LABEL[l.status] ?? l.status}</TableCell>
                  </TableRow>
                ))}
              </React.Fragment>
            ))}
          </React.Fragment>
        ))}
      </TableBody>
    </Table>
  );
});

/** The library list's empty state (M08 §3.2): the same two actions. */
export function SkillsEmpty({ testId = 'skills-empty' }: { testId?: string }) {
  return (
    <Card>
      <Empty data-testid={testId}>
        <EmptyHeader>
          <EmptyTitle>No skills yet</EmptyTitle>
          <EmptyDescription>Describe a new skill and FounderOS proposes where it belongs, or import a folder of SKILL.md files.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex flex-row flex-wrap justify-center gap-2">
          <SkillsActions />
        </EmptyContent>
      </Empty>
    </Card>
  );
}
