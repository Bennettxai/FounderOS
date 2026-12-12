import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Ask } from '@/components/ui/ask';
import { AgentAvatar } from '@/avatars';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Blob } from '@/components/ui/blob';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { onFosEvent } from '@/api/events';
import { departmentsOf } from '@/graph/layout/brain-radial';
import type { BrainScene } from '@/graph/scene/brain-scene';
import { BrainStage, type StageMode } from '@/graph/scene/brain-stage';
import { HOOKS, readHookOptions } from '@/graph/scene/hooks';
import { KIND } from '@/graph/scene/model';
import { deptToken } from '@/graph/scene/palette';
import type { GraphNode, GraphPayload } from '@/graph/types';
import { OE_SLUG, deptUuid, focusQuery, type BrainState } from '../api';
import { BrainStateBadge } from '../state';
import { blobState } from '../sections/health';
import { DetailCard, type CardNode } from './detail-card';
import { CoreOrb } from './orb';
import { StageOverlay } from './overlay';
import { PulseQueue, type PulseEvent } from './pulses';
import { installBrainHooks } from './test-api';
import { arrivalNow, markArrived } from './arrival';
import { avatarAgentOf, buildStageSprites, type KnownAgent } from './avatars';

/** The ask pill types its suggestions once after the stage arrives or a focus lands, then rests (React stays idle). */
const TYPING_MS = 5200;
/** After a focus, the typing waits this long behind the page's filter render. */
const TYPING_AFTER_MS = 1200;

export type StageFocus = { mode: StageMode; deptId: string | null };

export type StageHandle = {
  stage: () => BrainStage | null;
  focusDept: (deptNodeId: string | null) => void;
};

export type StageProps = {
  payload: GraphPayload | undefined;
  core: GraphPayload | undefined;
  graphError: string | null;
  state: BrainState | undefined;
  workspace: string;
  /** Files in the brain (meta.core.pages_total), null when not reported. */
  files: number | null;
  /** All files of a department (meta.departments[].files_total), for "All N in Files". */
  filesTotal: (deptId: string) => number | null;
  focus: StageFocus;
  onFocus: (f: StageFocus) => void;
  onMore: (deptNodeId: string) => void;
  onAsk: (question: string) => void;
  onOpenFile: (uri: string, title: string) => void;
  onRetry: () => void;
  /** The entrance settled (the page then mounts its sections). */
  onSettled: () => void;
  /** The page's sections are in (the pill starts typing after them). */
  sectionsReady: boolean;
  onCard: (card: CardNode | null) => void;
  handle: React.Ref<StageHandle>;
  /**
   * The workspace's agents with their avatars (W05), once the page has read
   * them (after the entrance). Until then undefined, and the graph draws its
   * agents as dots; the seats and the screen-reader table use the defaults.
   */
  agents?: readonly KnownAgent[];
};

const initials = (name: string) => {
  const w = name.trim().split(/\s+/).filter(Boolean);
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[1]?.[0] ?? '') : '')).toUpperCase();
};

/** The department's typed suggestions for the ask pill (§W06-32). */
function suggestions(dept: GraphNode | null): string[] {
  if (!dept) return ['Ask what the brain knows', 'What did the brain learn this week?', 'Which files does Sales lean on?'];
  const n = dept.label;
  return [`What does ${n} know about pricing?`, `What did ${n} learn this week?`, `Which files does ${n} use most?`];
}

/**
 * The stage (W06-24): the first region of the Brain page, the graph and only
 * four things over it at rest (the core orb, the department labels, the ask
 * pill and the OE chip; the seats are the graph's own). The engine and the
 * overlay run outside React; React renders the stage's DOM once and again
 * only when data, the OE state, the focus filter or the detail card change.
 */
export function BrainStageView(props: StageProps) {
  const { payload, core, graphError, state, workspace, files, focus, handle } = props;
  const stageEl = React.useRef<HTMLElement>(null);
  const layerEl = React.useRef<HTMLDivElement>(null);
  const overlayEl = React.useRef<HTMLDivElement>(null);
  const orbEl = React.useRef<HTMLDivElement>(null);
  const ringEl = React.useRef<HTMLDivElement>(null);
  const chipEl = React.useRef<HTMLElement>(null);
  const chipName = React.useRef<HTMLDivElement>(null);
  const chipKind = React.useRef<HTMLDivElement>(null);
  const liveEl = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<BrainStage | null>(null);
  const overlayRef = React.useRef<StageOverlay | null>(null);
  const propsRef = React.useRef(props);
  React.useLayoutEffect(() => {
    propsRef.current = props;
  });
  const [cardState, setCardState] = React.useState<{ card: CardNode; sheet: boolean } | null>(null);
  const [arrival] = React.useState(arrivalNow);
  // The count line's ticks belong to the figure they were added to: a new figure starts at 0.
  const [tickState, setTickState] = React.useState<{ files: number | null; n: number }>({ files, n: 0 });
  const ticks = tickState.files === files ? tickState.n : 0;
  const filesRef = React.useRef(files);
  React.useLayoutEffect(() => {
    filesRef.current = files;
  });
  const [typing, setTyping] = React.useState(false);
  /** The pill has typed once (tests wait for its rest after that). */
  const [typed, setTyped] = React.useState(false);
  const typingTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const settledAt = React.useRef(false);
  const typedOnce = React.useRef(false);
  /** The pill types once the stage has settled and the page's sections are in (never racing their render). */
  const startTypingWhenReady = () => {
    if (typedOnce.current || !settledAt.current || !propsRef.current.sectionsReady) return;
    typedOnce.current = true;
    typingTimer.current = setTimeout(() => {
      setTyping(true);
      setTyped(true);
    }, 300);
  };
  React.useEffect(() => {
    if (props.sectionsReady) startTypingWhenReady();
  }, [props.sectionsReady]);
  React.useEffect(() => () => {
    if (typingTimer.current) clearTimeout(typingTimer.current);
  }, []);
  const [ask, setAsk] = React.useState('');
  const labels = React.useRef(new Map<string, string>());
  const nodes = React.useRef(new Map<string, GraphNode>());
  const qc = useQueryClient();
  const qcRef = React.useRef(qc);
  React.useLayoutEffect(() => {
    qcRef.current = qc;
  }, [qc]);
  /** Nodes the focus extras brought (W06-19), kept across payload refreshes for labels and cards. */
  const extraNodes = React.useRef(new Map<string, GraphNode>());
  /** Fetch a department's focus extras (cached) and hand them to the stage; a failed read changes nothing. */
  const loadExtras = React.useRef((st: BrainStage, id: string) => {
    qcRef.current
      .fetchQuery(focusQuery(id))
      .then((x) => {
        const extra = [...x.agents, ...x.skills, ...x.files] as GraphNode[];
        for (const n of extra) {
          extraNodes.current.set(n.id, n);
          if (!nodes.current.has(n.id)) nodes.current.set(n.id, n);
          if (!labels.current.has(n.id)) labels.current.set(n.id, n.kind === 'knowledge_page' ? String(n.data?.title ?? n.label) : n.label);
        }
        st.setFocusExtras(id, { nodes: extra, edges: x.edges as GraphPayload['edges'] });
      })
      .catch(() => undefined);
  });

  const depts = React.useMemo(() => (payload ? departmentsOf(payload) : []), [payload]);
  const known = React.useMemo(() => (props.agents ? new Map(props.agents.map((a) => [a.id, a])) : null), [props.agents]);
  const nodeById = React.useMemo(() => new Map((payload?.nodes ?? []).map((n) => [n.id, n])), [payload]);

  // W05-16: the agents on the graph as their avatars, from W05's atlas. Built once the page has the
  // agents (after the entrance), again when they, the payload, the ground or reduced motion change.
  const [spriteKey, setSpriteKey] = React.useState(0);
  React.useEffect(() => {
    const bump = () => setSpriteKey((k) => k + 1);
    const mo = new MutationObserver(bump);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ground', 'data-motion'] });
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    mq.addEventListener('change', bump);
    return () => {
      mo.disconnect();
      mq.removeEventListener('change', bump);
    };
  }, []);
  React.useEffect(() => {
    const st = stageRef.current;
    if (!st || !payload || !props.agents) return;
    let live = true;
    const agentNodes = new Map<string, Pick<GraphNode, 'id' | 'label' | 'status'>>();
    for (const n of payload.nodes) if (n.kind === 'agent') agentNodes.set(n.id, n);
    // The agents a focus brings (W06-19) are in the query: they get their sprites too.
    for (const a of props.agents) if (!agentNodes.has(`agent:${a.id}`)) agentNodes.set(`agent:${a.id}`, { id: `agent:${a.id}`, label: a.name, status: a.status ?? 'idle' });
    void buildStageSprites([...agentNodes.values()], known, st.engine.reducedMotion)
      .then((set) => {
        if (live && stageRef.current === st) st.engine.setSprites(set);
      })
      .catch((err) => console.warn('The Brain avatar atlas failed; agents stay dots:', err));
    return () => {
      live = false;
    };
  }, [payload, props.agents, known, spriteKey]);
  const loadedKey = React.useRef<string | null>(null);
  const settledOnce = React.useRef(false);

  // The engine, the overlay and the pulse queue: made once.
  React.useEffect(() => {
    performance.mark('kg:mount');
    const layer = layerEl.current!;
    const hooks = readHookOptions();
    let overlay: StageOverlay | null = null;
    let frameHook: (() => void) | null = null;
    let modeTimer: ReturnType<typeof setTimeout> | null = null;
    const labelOf = (i: number) => {
      const id = stage.engine.model?.ids[i] ?? '';
      return labels.current.get(id.replace(/^dive:/, '')) ?? id;
    };
    let made: BrainStage;
    try {
      made = new BrainStage(layer, {
        renderer: hooks.renderer,
        frozenTime: hooks.frozenTime,
        particles: hooks.particles,
        onFrame: () => {
          overlay?.onFrame();
          frameHook?.();
        },
        events: {},
      });
    } catch (err) {
      // Neither WebGL2 nor a 2D canvas: the sections and the screen-reader table still hold everything.
      console.warn('The Brain graph could not start:', err);
      layer.setAttribute('data-renderer', 'none');
      return;
    }
    const stage = made;
    overlay = new StageOverlay(
      stage,
      { stage: stageEl.current!, layer, overlay: overlayEl.current!, orb: orbEl.current!, ring: ringEl.current!, chip: chipEl.current!, chipName: chipName.current!, chipKind: chipKind.current!, live: liveEl.current! },
      labelOf,
    );
    stageRef.current = stage;
    overlayRef.current = overlay;
    const ov = overlay;
    const canvasA11y = () => {
      const c = stage.engine.canvas;
      c.setAttribute('role', 'img');
      c.setAttribute('aria-roledescription', 'graph');
      c.setAttribute('aria-describedby', 'brain-sr-table');
    };
    canvasA11y();
    /** The card's node, its kind and department, read when it opens (never during render). */
    const cardFor = (st: BrainStage, i: number): { card: CardNode; sheet: boolean } | null => {
      const m = st.engine.model;
      if (!m || i >= m.n) return null;
      const id = m.ids[i].replace(/^dive:/, '');
      const node = nodes.current.get(id);
      if (!node) return null;
      const k = m.kind[i];
      const kind = k === KIND.agent ? 'agent' : k === KIND.skill ? 'skill' : k === KIND.support ? 'support' : 'file';
      const deptIdx = st.scene?.dept[i] ?? -1;
      let department: string | null = deptIdx >= 0 ? (st.restLayout?.seats[deptIdx]?.name ?? null) : null;
      if (department === null && typeof node.data?.department_id === 'string') department = nodes.current.get(`department:${deptUuid(node.data.department_id)}`)?.label ?? null;
      return { card: { node, kind, department }, sheet: st.engine.cssW < 1000 };
    };
    stage.setEvents({
      onScene: (scene: BrainScene) => {
        // "+N" as the layout counted it.
        for (const n of scene.rest.nodes) if (n.kind === 'more') labels.current.set(n.id, `${n.label} more`);
        ov.onScene(scene);
        canvasA11y();
        const r = scene.rest;
        const count = (k: number) => scene.kind.reduce((a, x, i) => a + (x === k && scene.source[i] === 'rest' ? 1 : 0), 0);
        stage.engine.canvas.setAttribute(
          'aria-label',
          `Brain graph: ${r.seats.length} departments, ${count(KIND.agent)} agents, ${count(KIND.skill)} skills and ${count(KIND.file)} files drawn. Left and Right move between departments, Up and Down along one, Enter opens, Escape goes back.`,
        );
      },
      onShift: (scene: BrainScene) => ov.onShift(scene),
      onMode: (mode, dept) => {
        ov.onMode(mode);
        const id = dept >= 0 ? (stage.restLayout?.seats[dept]?.id ?? null) : null;
        // W06-19: the department's extras (prefetched once the entrance settles; cached) join the fan.
        if (mode === 'focus' && id) loadExtras.current(stage, id);
        // The page follows (the sections filter, the chip) once the move has landed, so React's work
        // never shares a frame with the turn; the engine and the overlay answer at once.
        if (modeTimer) clearTimeout(modeTimer);
        const d = stage.engine.durations;
        const wait = stage.engine.reducedMotion ? 0 : mode === 'core' ? d.page : mode === 'focus' ? d.turn + 180 : 600;
        modeTimer = setTimeout(() => {
          modeTimer = null;
          // The pill rests first (a small urgent render), so nothing interrupts the page's filter, which
          // renders as a transition in small slices; a focus types its suggestions again after it.
          if (typingTimer.current) clearTimeout(typingTimer.current);
          setTyping(false);
          React.startTransition(() => propsRef.current.onFocus({ mode, deptId: id }));
          if (mode === 'focus') typingTimer.current = setTimeout(() => setTyping(true), TYPING_AFTER_MS);
        }, wait);
      },
      onSelect: (i) => setCardState(i >= 0 ? cardFor(stage, i) : null),
      onHover: (i) => ov.onHover(i),
      onCursor: (i) => ov.onCursor(i),
      onMore: (dept) => {
        const id = stage.restLayout?.seats[dept]?.id;
        if (id) propsRef.current.onMore(id);
      },
    });

    // The ingest pulse (W06-41): straight from the brain.learned event, never a refetch.
    const queue = new PulseQueue({
      fire: (it) => {
        const rest = stage.restLayout;
        const dept = it.department_id && rest ? rest.seats.findIndex((s) => deptUuid(s.id) === it.department_id) : -1;
        if (stage.engine.reducedMotion || stage.engine.renderer.kind !== 'webgl2') {
          ov.pulseRing(dept);
          return true;
        }
        return stage.spark(dept);
      },
      tick: (n) =>
        setTickState((t) => {
          const f = filesRef.current;
          return { files: f, n: (t.files === f ? t.n : 0) + n };
        }),
      duration: () => (stage.engine.reducedMotion ? 2000 : stage.engine.durations.pulse),
    });
    const off = onFosEvent('brain', (e) => {
      if (e.type === 'brain.learned' && e.data && typeof e.data === 'object') queue.push(e.data as PulseEvent);
    });
    const hooksApi = HOOKS ? installBrainHooks(stage, ov, queue) : null;
    frameHook = hooksApi?.onFrame ?? null;
    return () => {
      // A remount (StrictMode, a workspace switch) loads its own stage from scratch.
      loadedKey.current = null;
      settledOnce.current = false;
      if (modeTimer) clearTimeout(modeTimer);
      off();
      queue.destroy();
      hooksApi?.uninstall();
      ov.destroy();
      stage.destroy();
      stageRef.current = null;
      overlayRef.current = null;
    };
  }, []);

  React.useImperativeHandle(handle, () => ({
    stage: () => stageRef.current,
    focusDept: (id) => {
      const st = stageRef.current;
      if (!st) return;
      if (!id) {
        if (st.mode === 'focus') st.home();
      } else st.focusById(id);
    },
  }));

  // Data: the first payload loads (with the entrance on a first visit), later ones update in place.
  React.useEffect(() => {
    const st = stageRef.current;
    if (!st || !payload) return;
    labels.current = new Map(payload.nodes.map((n) => [n.id, n.kind === 'knowledge_page' ? String(n.data?.title ?? n.label) : n.label]));
    nodes.current = new Map(payload.nodes.map((n) => [n.id, n]));
    if (core) for (const n of core.nodes) {
      labels.current.set(n.id, n.kind === 'knowledge_page' ? String(n.data?.title ?? n.label) : n.label);
      if (!nodes.current.has(n.id)) nodes.current.set(n.id, n);
    }
    for (const n of extraNodes.current.values()) {
      if (!nodes.current.has(n.id)) nodes.current.set(n.id, n);
      if (!labels.current.has(n.id)) labels.current.set(n.id, n.kind === 'knowledge_page' ? String(n.data?.title ?? n.label) : n.label);
    }
    const key = payload.meta?.content_key ?? `${payload.nodes.length}`;
    if (loadedKey.current === key) return;
    const first = loadedKey.current === null;
    loadedKey.current = key;
    /** The entrance settled: the page mounts its sections, and the pill types its suggestions once. */
    const watchSettle = (st: BrainStage) => {
      if (settledOnce.current) return;
      const done = () => {
        if (settledOnce.current) return;
        settledOnce.current = true;
        performance.mark('kg:settled');
        settledAt.current = true;
        propsRef.current.onSettled();
        startTypingWhenReady();

      };
      const tick = () => {
        if (!stageRef.current) return;
        const m = st.engine.model;
        const T = st.engine.sceneNow();
        // A frozen clock (test builds) never runs the loop: it has settled as far as it will.
        if (!m || !m.moving(T) || readHookOptions().frozenTime !== null) done();
        else setTimeout(tick, Math.max(16, m.transitionEnd - T));
      };
      tick();
    };
    const received = performance.now();
    if (first) {
      performance.mark('kg:payload', { startTime: received });
      void st.load(payload, undefined, arrival === 'entrance' ? 'entrance' : 'snap', { worker: true }).then(() => {
        markArrived();
        watchSettle(st);
        // Every department's focus extras (W06-19) load now; the stage keeps them for the next
        // rebuild it makes anyway (the dive's), so a focus later is one motion with nothing to fetch.
        for (const seat of st.restLayout?.seats ?? []) loadExtras.current(st, seat.id);
      });
    } else void st.update(payload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload, core]);

  React.useEffect(() => {
    if (core) void stageRef.current?.loadCore({ payload: core });
  }, [core]);

  // The pill's typed suggestions: one pass, then the static placeholder.
  React.useEffect(() => {
    if (!typing) return;
    const t = setTimeout(() => setTyping(false), TYPING_MS);
    return () => clearTimeout(t);
  }, [typing, focus.deptId]);

  const card = cardState?.card ?? null;
  React.useEffect(() => propsRef.current.onCard(card), [card]);

  const focusedDept = focus.deptId ? (depts.find((d) => d.id === focus.deptId) ?? null) : null;
  const placeholders = React.useMemo(() => suggestions(focusedDept), [focusedDept]);
  const live = state?.state === 'live';
  // The true count from /brain/focus once it has answered (W06-19), else the graph meta's.
  const focusTotal = focus.deptId ? qc.getQueryData(focusQuery(focus.deptId).queryKey)?.files_total : undefined;
  const total = focus.deptId ? (focusTotal !== undefined ? focusTotal : props.filesTotal(focus.deptId)) : null;
  const closeCard = () => stageRef.current?.select(-1);

  return (
    <section ref={stageEl} className="brain-stage" data-layout="brain.graph" data-testid="kg-stage" aria-label="Brain graph" data-mode={focus.mode} data-state={props.sectionsReady ? undefined : 'loading'}>
      <div className="brain-ground" aria-hidden data-kg-part="ground" />
      <div ref={layerEl} className="brain-graph" data-kg-part="graph" data-arrival={arrival}>
        <div ref={overlayEl} className="brain-overlay">
          {depts.map((d, i) => (
            <div key={d.id} className="brain-seat" data-kg-seat={d.id} data-kg-part="seat" style={{ opacity: 0, ['--seat-tint' as string]: `var(${deptToken(i, typeof d.data?.colour_token === 'string' ? d.data.colour_token : null)})` }} aria-hidden>
              {typeof d.data?.lead_agent_id === 'string' && nodeById.get(d.data.lead_agent_id) ? (
                // The lead agent's avatar (W06 §5 seats, W05 §3.6); the department name is the label beside it.
                <AgentAvatar agent={avatarAgentOf(nodeById.get(d.data.lead_agent_id)!, known)} size="lg" decorative className="size-full" state={nodeById.get(d.data.lead_agent_id)!.status === 'running' ? 'working' : 'idle'} />
              ) : (
                <Avatar className="size-full">
                  <AvatarFallback>{initials(d.label)}</AvatarFallback>
                </Avatar>
              )}
            </div>
          ))}
          <CoreOrb workspace={workspace} state={state} files={files === null ? null : files + ticks} graphError={graphError} mode={focus.mode} onRetry={props.onRetry} orbRef={orbEl} />
          <div ref={ringEl} className="brain-ring glass-focus" data-kg-part="ring" aria-hidden hidden />
        </div>
      </div>
      <Card ref={chipEl} variant="raised" padding="none" className="brain-chip px-3 py-2" data-kg-part="hover" data-testid="brain-hover-chip" hidden aria-hidden>
        <div ref={chipName} className="truncate text-body text-g-ink" />
        <div ref={chipKind} className="text-faint text-g-muted" />
      </Card>
      <div ref={liveEl} className="sr-only" aria-live="polite" data-testid="brain-announce" />
      <div className="brain-oe flex items-center gap-2" data-kg-part="chip" data-testid="brain-oe-chip" data-depends={OE_SLUG}>
        <Blob state={blobState(state)} label={`OptimalEngine: ${state?.state ?? 'checking'}`} size={16} />
        {state ? <BrainStateBadge state={state} /> : null}
      </div>
      <div className="brain-ask" data-kg-part="pill" data-testid="brain-ask-pill" data-typing={typing ? 'true' : 'false'} data-typed={typed ? 'true' : 'false'}>
        <Ask
          label="Ask from the graph"
          placeholder={focusedDept ? `Ask about ${focusedDept.label}` : 'Ask what the brain knows'}
          typedPlaceholders={typing ? placeholders : undefined}
          value={ask}
          onValueChange={setAsk}
          onSubmit={(v) => {
            props.onAsk(v);
            setAsk('');
          }}
          disabled={!live}
          disabledReason={!state ? 'Checking the brain' : state.state === 'none' ? 'The brain is not set up' : state.state === 'down' ? 'The brain is down' : 'Ask needs a live brain'}
          sendLabel="Ask"
        />
      </div>
      {focus.mode === 'focus' && focus.deptId ? (
        <div className="absolute end-4 top-4 z-[2]" data-kg-part="files-link">
          <Button size="sm" variant="ghost" onClick={() => props.onMore(focus.deptId!)} data-testid="brain-all-files">
            {total === null ? 'Files in the brain' : `All ${total.toLocaleString('en-US')} in Files`}
          </Button>
        </div>
      ) : null}
      {card && payload ? (
        <DetailCard
          item={card}
          payload={core ? { nodes: [...payload.nodes, ...core.nodes], edges: payload.edges } : payload}
          sheet={cardState?.sheet ?? false}
          onClose={closeCard}
          onOpenFile={props.onOpenFile}
          onAsk={(q) => {
            closeCard();
            props.onAsk(q);
          }}
        />
      ) : null}
    </section>
  );
}
