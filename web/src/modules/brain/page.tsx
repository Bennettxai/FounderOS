import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUp } from 'lucide-react';
import { Blob } from '@/components/ui/blob';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Page } from '@/components/ui/page';
import { Stagger } from '@/components/ui/stagger';
import { H2, Muted } from '@/components/ui/typography';
import { useInView } from '@/hooks/use-in-view';
import { useCurrentWorkspace } from '@/lib/workspaces';
import { agentsQuery } from '@/modules/agents/api';
import { useScreenContext } from '@/modules/agents/public';
import type { GraphNode, GraphPayload } from '@/graph/types';
import { brainCoreQuery, brainGraphQuery, deptUuid, type BrainDepartmentMeta, type BrainState } from './api';
import { BrainAskSection, type AskSummary } from './ask';
import { BrainFilesSection, type FilesScope } from './files';
import { BrainPreviewSheet } from './preview';
import { CoverageSection } from './sections/coverage';
import { HealthSection, blobState } from './sections/health';
import { LearnedSection } from './sections/learned';
import type { CardNode } from './stage/detail-card';
import type { StageFocus, StageHandle } from './stage/stage';
import { arrivalNow } from './stage/arrival';
import { useBrainState } from './state';
import { ScreenReaderTable } from './tree/sr-table';
import { useInstrumentOn } from './instrument-flag';
import './brain.css';

/** The engine, its layouts and the stage load as their own chunk (W06-38: at most 60 KB gzip, no d3-force). */
const BrainStageView = React.lazy(() => import('./stage/stage').then((m) => ({ default: m.BrainStageView })));
/** 2.2's Instrument stage (B-64), its own chunk, behind FOS_INSTRUMENT (CR83). */
const InstrumentBrain = React.lazy(() => import('./instrument').then((m) => ({ default: m.InstrumentBrain })));
export const preloadStage = () => import('./stage/stage');

export type BrainSection = 'ask' | 'learned' | 'files' | 'coverage' | 'health';
export const SECTIONS: { id: BrainSection; title: string }[] = [
  { id: 'ask', title: 'Ask' },
  { id: 'learned', title: 'Recently learned' },
  { id: 'files', title: 'Files' },
  { id: 'coverage', title: 'Coverage' },
  { id: 'health', title: 'Engine health' },
];

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A section of the page: a frost-free glass face (CR14) that arrives when it comes into view. */
function Section({ id, title, action, children, onView }: { id: BrainSection; title: string; action?: React.ReactNode; children: React.ReactNode; onView: (id: BrainSection, on: boolean) => void }) {
  const [ref, inView] = useInView<HTMLElement>();
  const el = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => onView(id, e.isIntersecting), { rootMargin: '-120px 0px -40% 0px' });
    io.observe(node);
    return () => io.disconnect();
  }, [id, onView]);
  return (
    <section
      ref={(n) => {
        ref(n);
        el.current = n;
      }}
      id={`brain-${id}`}
      aria-labelledby={`brain-${id}-h`}
      data-section={id}
      data-testid={`brain-section-${id}`}
      className="brain-section flex min-w-0 flex-col gap-4"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <H2 id={`brain-${id}-h`} tabIndex={-1} className="brain-section-h outline-none">
          {title}
        </H2>
        {action}
      </div>
      <Card className={`brain-face min-w-0 ${inView ? 'glass-arrive' : 'opacity-0'}`}>{children}</Card>
    </section>
  );
}

/**
 * The Brain (W06): one page. The first screen is the graph and nothing else
 * (the stage); scrolling down reveals Ask, Recently learned, Files, Coverage
 * and Engine health, in that order. Focusing a department on the graph
 * filters the sections below to it (W06-31). `section` opens the page
 * scrolled to that section (the `/brain/files` and `/brain/ask` deep links).
 */
const NO_AGENTS: readonly [] = [];

export function BrainScreen({ section = null, question }: { section?: BrainSection | null; question?: string }) {
  const ws = useCurrentWorkspace();
  const instrument = useInstrumentOn();
  const state = useBrainState();
  const st: BrainState | undefined = state.data;
  const graph = useQuery(brainGraphQuery);
  const [settled, setSettled] = React.useState(false);
  // The dive's payload loads once the entrance has settled, so opening the core is instant.
  const core = useQuery({ ...brainCoreQuery, enabled: settled && !!st && (st.state === 'live' || st.state === 'snapshot') });
  // The agents' avatars (W05): read once the entrance has settled, so the first paint never waits on them.
  const agentsQ = useQuery({ ...agentsQuery, enabled: settled });
  const agents = agentsQ.data ?? (agentsQ.isError ? NO_AGENTS : undefined);
  const [focus, setFocus] = React.useState<StageFocus>({ mode: 'rest', deptId: null });
  const [ask, setAsk] = React.useState<{ q: string; n: number } | null>(question ? { q: question, n: 1 } : null);
  const [preview, setPreview] = React.useState<{ uri: string; title?: string } | null>(null);
  const [card, setCard] = React.useState<CardNode | null>(null);
  const [askSummary, setAskSummary] = React.useState<AskSummary | null>(null);
  const [inView, setInView] = React.useState<BrainSection | null>(section);
  const [docked, setDocked] = React.useState(false);
  const stage = React.useRef<StageHandle>(null);
  const stageBox = React.useRef<HTMLDivElement>(null);
  // Deep links and repeat visits (back and forward restore their scroll into them) mount the sections at
  // once; a first visit mounts them once the entrance has settled.
  const [repeat] = React.useState(() => arrivalNow() === 'fade');
  const sectionsOn = settled || repeat || !!section || !!question;

  const payload = graph.data as GraphPayload | undefined;
  const depts = React.useMemo(() => (payload?.nodes ?? []).filter((n) => n.kind === 'department'), [payload]);
  const deptNames = React.useMemo(() => new Map(depts.map((d) => [deptUuid(d.id), d.label])), [depts]);
  const meta = payload?.meta as (GraphPayload['meta'] & { departments?: BrainDepartmentMeta[]; core?: { pages_total: number | null } }) | undefined;
  const files = meta?.core ? num(meta.core.pages_total) : null;
  const deptMeta = React.useCallback((id: string) => meta?.departments?.find((d) => d.id === deptUuid(id)) ?? null, [meta]);
  const focusedDept: GraphNode | null = focus.deptId ? (depts.find((d) => d.id === focus.deptId) ?? null) : null;

  /**
   * The sections follow the focus (W06-31) at low priority: the focus reaches the page once the move
   * has landed, and React renders the filtered sections as a deferred, interruptible pass, so they
   * never take a frame from the wheel.
   */
  const applied = React.useDeferredValue(focus.deptId);
  const appliedDept: GraphNode | null = applied ? (depts.find((d) => d.id === applied) ?? null) : null;
  const appliedMeta = appliedDept ? deptMeta(appliedDept.id) : null;
  const filesScope: FilesScope = React.useMemo(() => (appliedDept ? { deptName: appliedDept.label, slug: appliedMeta?.oe_node ?? null } : null), [appliedDept, appliedMeta]);
  const graphError = graph.isError ? (graph.error instanceof Error ? graph.error.message : 'The graph could not load.') : null;

  /**
   * Bring a section's heading to the top and keep it there while the content
   * above it is still arriving (the stage's chunk, the lists loading), until
   * the person scrolls or 4 s pass.
   */
  const pin = React.useRef<(() => void) | null>(null);
  const scrollTo = React.useCallback((id: BrainSection) => {
    const h = document.getElementById(`brain-${id}-h`);
    if (!h) return;
    pin.current?.();
    const place = () => h.scrollIntoView({ block: 'start', behavior: 'auto' });
    place();
    h.focus({ preventScroll: true });
    const root = h.closest('[data-module="brain"]');
    if (!root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(place);
    ro.observe(root);
    const stop = () => {
      ro.disconnect();
      clearTimeout(timer);
      for (const e of ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const) window.removeEventListener(e, stop, true);
      if (pin.current === stop) pin.current = null;
    };
    const timer = setTimeout(stop, 4000);
    for (const e of ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const) window.addEventListener(e, stop, { capture: true, passive: true });
    pin.current = stop;
  }, []);
  React.useEffect(() => () => pin.current?.(), []);

  // A deep link lands on its section (unless the router restored a scroll position: back and forward keep it).
  React.useEffect(() => {
    if (!section) return;
    const id = requestAnimationFrame(() => {
      if (window.scrollY > 0) return;
      scrollTo(section);
    });
    return () => cancelAnimationFrame(id);
  }, [section, scrollTo]);

  // CR21: the chat dock's bar stands down while the stage is on screen (brain.css reads these on <html>).
  React.useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-brain-page', '');
    return () => {
      root.removeAttribute('data-brain-page');
      root.removeAttribute('data-brain-stage-onscreen');
    };
  }, []);
  React.useEffect(() => {
    document.documentElement.toggleAttribute('data-brain-stage-onscreen', !docked);
  }, [docked]);

  // The docked pill: once the stage is fully off screen.
  React.useEffect(() => {
    const el = stageBox.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setDocked(!e.isIntersecting), { rootMargin: '-56px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const onView = React.useCallback((id: BrainSection, on: boolean) => {
    setInView((cur) => (on ? id : cur === id ? null : cur));
  }, []);

  // Screen context for the chat dock (W06-37).
  const counts = React.useMemo(() => {
    const c: Record<string, number> = {};
    for (const n of payload?.nodes ?? []) c[n.kind] = (c[n.kind] ?? 0) + 1;
    return c;
  }, [payload]);
  const focusLines = React.useMemo(() => {
    if (!focusedDept || !payload) return [];
    const agents = payload.nodes.filter((n) => n.kind === 'agent' && (n.parent_id === focusedDept.id || `department:${String(n.data?.department_id ?? '')}` === focusedDept.id));
    const ids = new Set(agents.map((a) => a.id));
    const skills = payload.edges
      .filter((e) => e.kind === 'uses_skill' && ids.has(e.source))
      .map((e) => payload.nodes.find((x) => x.id === e.target)?.label)
      .filter(Boolean);
    const dm = deptMeta(focusedDept.id);
    return [
      `Focused department: ${focusedDept.label} (brain folder ${dm?.oe_node ?? 'not mapped'}, ${dm?.files_total ?? 'files not reported'}${dm?.files_total != null ? ' files' : ''}).`,
      `Its agents: ${agents.map((a) => a.label).join(', ') || 'none'}.`,
      `Its skills: ${[...new Set(skills)].join(', ') || 'none'}.`,
    ];
  }, [focusedDept, payload, deptMeta]);
  useScreenContext({
    title: 'Brain',
    selectedIds: card ? [card.node.id] : focusedDept ? [focusedDept.id] : [],
    summary: [
      `The brain is ${st?.state ?? 'loading'}${st?.keyword_only ? ' (keyword search only)' : ''}${st?.engine ? `, on the ${st.engine.kind} engine` : ''}.`,
      `Drawn: ${counts.department ?? 0} departments, ${counts.agent ?? 0} agents, ${counts.skill ?? 0} skills, ${counts.knowledge_page ?? 0} files. Files in the brain: ${files ?? 'not reported'}.`,
      `View: ${focus.mode === 'core' ? 'the open core' : focus.mode === 'focus' ? 'one department' : 'every department'}.`,
      ...focusLines,
      `Section in view: ${inView ? (SECTIONS.find((s) => s.id === inView)?.title ?? inView) : 'the graph'}.`,
      card
        ? `Open card: ${card.kind} ${card.node.kind === 'knowledge_page' ? String(card.node.data?.title ?? card.node.label) : card.node.label}${card.department ? ` in ${card.department}` : ''}.`
        : 'No card open.',
      askSummary?.question ? `Last question: ${askSummary.question} (${askSummary.status}).` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    quickActions: [
      focusedDept
        ? { label: `What does ${focusedDept.label} do?`, prompt: `What does the ${focusedDept.label} department do?` }
        : { label: 'What did the brain learn this week?', prompt: 'What did the brain learn this week?' },
      ...(card?.kind === 'agent' ? [{ label: `Which skills does ${card.node.label} use?`, prompt: `Which skills does ${card.node.label} use?` }] : []),
      ...(card?.kind === 'file' ? [{ label: 'Summarise this file', prompt: `Summarise ${String(card.node.data?.title ?? card.node.label)}.` }] : []),
    ],
  });

  const askFromOutside = React.useCallback(
    (q: string) => {
      setAsk((a) => ({ q, n: (a?.n ?? 0) + 1 }));
      requestAnimationFrame(() => scrollTo('ask'));
    },
    [scrollTo],
  );

  const showFiles = React.useCallback(
    (deptId: string) => {
      stage.current?.focusDept(deptId);
      setFocus((f) => (f.deptId === deptId ? f : { mode: 'focus', deptId }));
      requestAnimationFrame(() => scrollTo('files'));
    },
    [scrollTo],
  );

  const stageShell = <section className="brain-stage" data-layout="brain.graph" data-testid="kg-stage" aria-label="Brain graph" aria-busy="true" data-state="loading" />;

  return (
    <div data-module="brain" data-testid="brain-page" data-layout-content="" data-stage-onscreen={docked ? undefined : ''} className="flex min-w-0 flex-col">
      <h1 className="sr-only">Brain</h1>
      <div ref={stageBox}>
        {instrument === null ? (
          stageShell
        ) : instrument ? (
          <React.Suspense fallback={stageShell}>
            <InstrumentBrain
              payload={payload}
              core={core.data as GraphPayload | undefined}
              state={st}
              graphError={graphError}
              onAsk={askFromOutside}
              onRetry={() => {
                void state.refetch();
                void graph.refetch();
              }}
              onSettled={() => React.startTransition(() => setSettled(true))}
            />
          </React.Suspense>
        ) : (
          <React.Suspense fallback={stageShell}>
            <BrainStageView
              handle={stage}
              payload={payload}
              core={core.data as GraphPayload | undefined}
              graphError={graphError}
              state={st}
              workspace={ws.workspace?.name ?? ''}
              files={files}
              filesTotal={(id) => deptMeta(id)?.files_total ?? null}
              focus={focus}
              onFocus={setFocus}
              onMore={showFiles}
              onAsk={askFromOutside}
              onOpenFile={(uri, title) => setPreview({ uri, title })}
              onRetry={() => {
                void state.refetch();
                void graph.refetch();
              }}
              onSettled={() => React.startTransition(() => setSettled(true))}
              sectionsReady={sectionsOn}
              onCard={setCard}
              agents={agents}
            />
          </React.Suspense>
        )}
      </div>
      <div className="brain-dock-row" data-testid="brain-dock-row">
        {docked ? (
          <Button variant="outline" size="sm" className="glass-arrive" data-kg-part="docked" data-testid="brain-docked-pill" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
            <Blob state={blobState(st)} label={`OptimalEngine: ${st?.state ?? 'checking'}`} size={12} />
            Brain · {st?.state === 'live' ? 'Live' : st?.state === 'snapshot' ? 'Snapshot' : st?.state === 'down' ? 'Down' : 'Not set up'}
            {files !== null && (st?.state === 'live' || st?.state === 'snapshot') ? ` · ${files.toLocaleString('en-US')} files` : ''}
            <ArrowUp />
          </Button>
        ) : null}
      </div>
      <div data-layout="brain.sections" data-testid="brain-sections" data-state={sectionsOn ? undefined : 'loading'} data-filter={applied ?? 'all'}>
        <Page className="pt-4">
          <div className="brain-focus-row flex flex-wrap items-center gap-2" data-testid="brain-focus-filter">
            {focusedDept ? (
              <>
                <Muted>Showing</Muted>
                <Chip onRemove={() => stage.current?.focusDept(null)} removeLabel={`Show every department, not just ${focusedDept.label}`} data-testid="brain-focus-chip">
                  {focusedDept.label}
                </Chip>
              </>
            ) : null}
          </div>
          <Stagger effect="none" className="flex min-w-0 flex-col gap-12">
            <Section id="ask" title="Ask" onView={onView}>
              {sectionsOn ? <BrainAskSection request={ask} onSummary={setAskSummary} /> : <Muted>Loading</Muted>}
            </Section>
            <Section id="learned" title="Recently learned" onView={onView}>
              {sectionsOn ? <LearnedSection state={st} deptId={applied} departments={deptNames} /> : <Muted>Loading</Muted>}
            </Section>
            <Section id="files" title="Files" onView={onView}>
              {sectionsOn ? <BrainFilesSection scope={filesScope} /> : <Muted>Loading</Muted>}
            </Section>
            <Section id="coverage" title="Coverage" onView={onView}>
              {sectionsOn ? <CoverageSection state={st} deptId={applied} /> : <Muted>Loading</Muted>}
            </Section>
            <Section id="health" title="Engine health" onView={onView}>
              {sectionsOn ? <HealthSection state={st} /> : <Muted>Loading</Muted>}
            </Section>
          </Stagger>
        </Page>
      </div>
      {sectionsOn && !instrument ? <ScreenReaderTable payload={payload} focusedDeptId={focus.mode === 'focus' ? focus.deptId : null} agents={agents} /> : null}
      <BrainPreviewSheet uri={preview?.uri ?? null} title={preview?.title} onClose={() => setPreview(null)} />
    </div>
  );
}
