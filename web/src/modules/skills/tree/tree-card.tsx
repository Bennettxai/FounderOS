import * as React from 'react';
import { History, Pause, Play } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CountUp } from '@/components/ui/count-up';
import { DotNumber } from '@/components/ui/dot-number';
import { Orb } from '@/components/ui/orb';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, Small } from '@/components/ui/typography';
import { domainOf, groupNameOf, type GroupBy } from '@/graph/layout/skills-group';
import { bloomAngle, focusTreePose, type LayoutPref } from '@/graph/layout/skills-radial';
import { readHookOptions } from '@/graph/scene/hooks';
import type { GraphNode, GraphPayload } from '@/graph/types';
import { firstSeen, newestSkill, ownerNames, str } from '../model';
import { SkillsActions } from '../frame';
import { SkillsOverlay, type ChipInfo } from './overlay';
import { dateLabel, monthMarks, type ReplaySpeed, type Timeline } from './replay';
import { TREE_KIND } from './scene';
import { SkillsStage, type ReplayState } from './stage';
import { installSkillsHooks } from './test-api';

/** At most this many DOM labels at once (W07 §5.4). */
export const MAX_LABELS = 40;
/** Labels come back this long after a move starts (W06 §6.4's rhythm). */
const LABEL_DELAY_MS = 450;

type Label = { id: string; x: number; y: number; text: string; count?: number; kind: 'seat' | 'group' | 'leaf' | 'column'; angle?: number };

export type TreeCardHandle = { stage: () => SkillsStage | null };

export type TreeCardProps = {
  payload: GraphPayload | null;
  prefs: { layout: LayoutPref; groupBy: GroupBy };
  query: string;
  /** The domain tab (domain grouping focuses that domain). */
  tab: string | null;
  onTab: (domain: string | null) => void;
  onSelect: (slug: string) => void;
  onSeatOpen: (kind: string, ref: string | null, name: string) => void;
  onMore: (domain: string) => void;
  onFocusGroups: (domain: string | null, groups: string[]) => void;
  /** Loads the timeline (the replay asks for it on first use). */
  loadTimeline: () => Promise<Timeline>;
  /** ?replay=1&t= on arrival. */
  deepReplay: number | null;
  onReplay: (s: ReplayState) => void;
  handle?: React.Ref<TreeCardHandle>;
  height: number;
  /** The page's grid has rendered its deferred cards (the engine starts after them). */
  gridSettled?: boolean;
  /** The card's state when there is no tree to draw. */
  state: 'ready' | 'loading' | 'error' | 'empty';
  error?: React.ReactNode;
};

/**
 * The tree card (W07 §4): full width, a fixed height, overflow hidden; W06's
 * engine canvas, the labels, the core orb and its caption, the hover chip and
 * the replay bar. The page scrolls; the tree never does.
 */
export function TreeCard(props: TreeCardProps) {
  const { payload, prefs, query, tab, height, state } = props;
  const cardEl = React.useRef<HTMLDivElement>(null);
  const leanEl = React.useRef<HTMLDivElement>(null);
  const hostEl = React.useRef<HTMLDivElement>(null);
  const chipEl = React.useRef<HTMLDivElement>(null);
  const chipName = React.useRef<HTMLDivElement>(null);
  const chipPath = React.useRef<HTMLDivElement>(null);
  const chipMeta = React.useRef<HTMLDivElement>(null);
  const ringEl = React.useRef<HTMLDivElement>(null);
  const ringsEl = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<SkillsStage | null>(null);
  const overlayRef = React.useRef<SkillsOverlay | null>(null);
  const propsRef = React.useRef(props);
  React.useLayoutEffect(() => {
    propsRef.current = props;
  });
  const [labels, setLabels] = React.useState<{ items: Label[]; core: { x: number; y: number; shown: boolean }; more: { seat: number; n: number; x: number; y: number; w: number; domain: string }[]; caption: string }>({ items: [], core: { x: 0, y: 0, shown: false }, more: [], caption: '' });
  const [labelsOn, setLabelsOn] = React.useState(true);
  const [count, setCount] = React.useState<number | null>(null);
  const [newest, setNewest] = React.useState<{ name: string; when: string } | null>(null);
  const [replay, setReplay] = React.useState<ReplayState | null>(null);
  const labelTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPayload = React.useRef<GraphPayload | null>(null);

  React.useImperativeHandle(props.handle, () => ({ stage: () => stageRef.current }), []);

  /** Labels and the orb from the stage's targets (after a move, they fade back in at their new places). */
  const readLabels = React.useCallback(() => {
    const s = stageRef.current;
    if (!s?.scene || !s.layout || !s.h) return;
    const l = s.layout;
    const t = new Float32Array(4);
    const items: Label[] = [];
    const push = (x: Label) => {
      if (items.length < MAX_LABELS) items.push(x);
    };
    const sc = s.scene;
    const focusSeat = s.focusSeat;
    const iso = s.isoGroup;
    const pose = focusSeat >= 0 && l.mode === 'radial' ? focusTreePose(l, focusSeat, iso) : null;
    for (let i = 0; i < l.nodes.length; i++) {
      const d = l.nodes[i];
      if (d.kind !== 'seat' || d.hidden) continue;
      s.targetPx(i, t);
      if (t[3] <= 0.01) continue;
      push({ id: d.id, x: t[0], y: t[1], text: d.label, count: d.count, kind: l.mode === 'columns' ? 'column' : 'seat', angle: d.out });
    }
    for (let i = 0; i < l.nodes.length; i++) {
      const d = l.nodes[i];
      if (d.kind !== 'group' || d.hidden) continue;
      const show = l.mode === 'columns' || (focusSeat >= 0 && d.seat === focusSeat);
      if (!show) continue;
      s.targetPx(i, t);
      if (t[3] <= 0.01) continue;
      push({ id: d.id, x: t[0], y: t[1], text: d.label, count: d.count, kind: 'group' });
    }
    if (pose && iso >= 0) {
      for (let i = 0; i < l.nodes.length; i++) {
        const d = l.nodes[i];
        if (d.kind !== 'leaf' || d.seat !== focusSeat || d.group !== iso) continue;
        s.targetPx(i, t);
        push({ id: d.id, x: t[0], y: t[1], text: d.label, kind: 'leaf', angle: bloomAngle(l, pose, i) });
      }
    }
    const coreAt = s.targetPx(0, t);
    const more = l.more.map((m) => ({ ...m, domain: s.h!.seats[m.seat]?.key ?? '' }));
    setLabels({ items, core: { x: coreAt[0], y: coreAt[1], shown: l.mode === 'radial' && sc.kind[0] === TREE_KIND.core }, more, caption: s.h.caption });
  }, []);

  const refreshLabels = React.useCallback(
    (immediate = false) => {
      if (labelTimer.current) clearTimeout(labelTimer.current);
      const s = stageRef.current;
      if (immediate || s?.reduced) {
        readLabels();
        setLabelsOn(true);
        return;
      }
      setLabelsOn(false);
      labelTimer.current = setTimeout(() => {
        readLabels();
        setLabelsOn(true);
      }, LABEL_DELAY_MS);
    },
    [readLabels],
  );

  const chipInfo = React.useCallback((i: number): ChipInfo | null => {
    const s = stageRef.current;
    const p = lastPayload.current;
    if (!s?.scene || !s.layout || !p) return null;
    const k = s.scene.kind[i];
    const d = s.layout.nodes[i];
    if (!d) return null;
    if (k === TREE_KIND.leaf) {
      const lf = s.scene.leaf[i];
      const node = p.nodes.find((n) => n.id === lf?.nodeId) ?? (s.replaying ? undefined : undefined);
      const owners = ownerNames(p, node);
      const seen = node ? firstSeen(node) : '';
      const meta = [owners.length ? `Used by ${owners.slice(0, 3).join(', ')}${owners.length > 3 ? ` and ${owners.length - 3} more` : ''}` : 'No agent uses it', seen ? `First seen ${seen}` : ''].filter(Boolean).join(' · ');
      return { name: lf?.name ?? d.label, path: `${lf?.domain ?? ''} / ${lf?.group ?? ''}`, meta };
    }
    if (k === TREE_KIND.group) return { name: d.label, path: `${s.h?.seats[d.seat]?.name ?? ''} / ${d.label}`, meta: `${d.count} ${d.count === 1 ? 'skill' : 'skills'}` };
    if (k === TREE_KIND.seat) return { name: d.label, path: s.h?.by === 'domain' ? 'Domain' : s.h?.by === 'department' ? 'Department' : 'Agent', meta: `${d.count} ${d.count === 1 ? 'skill' : 'skills'}` };
    return null;
  }, []);

  // The hover chip is a frosted floating layer: its first composite and raster cost one long frame. Pay it with
  // the page's own first paint, before the engine starts, not on the first hover (W07-17).
  const cardReady = state === 'ready';
  React.useLayoutEffect(() => {
    const chip = chipEl.current;
    if (!cardReady || !chip || typeof chip.animate !== 'function') return;
    const warm = chip.animate([{ opacity: 0.01, transform: 'translate(24px, 24px)' }], { duration: 0, fill: 'forwards' });
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        raf = 0;
        warm.cancel();
      });
    });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      warm.cancel();
    };
  }, [cardReady]);

  // The engine waits once for the page's deferred grid (a refetch later never tears the stage down for it).
  const [gridOnce, setGridOnce] = React.useState(false);
  // Latched while rendering (React's "adjust state on a prop change"), never by an effect.
  if (!gridOnce && props.gridSettled !== false && state === 'ready' && payload) setGridOnce(true);
  const live = gridOnce && state === 'ready' && !!payload;

  // The stage: made once the card has a size and a payload.
  React.useLayoutEffect(() => {
    if (!live || !payload || stageRef.current || !hostEl.current) return;
    // The engine starts two frames after the page's own render, grid included, so the two never share one long
    // frame and its token reads find the page's style already clean.
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        raf = 0;
        start();
      });
    });
    let unhook: () => void = () => undefined;
    const start = () => {
      if (!hostEl.current) return;
      const hooks = readHookOptions();
      const stage = new SkillsStage(hostEl.current, {
        renderer: hooks.renderer,
        frozenTime: hooks.frozenTime,
        particles: hooks.particles,
        events: {
          onScene: () => refreshLabels(),
          onFocus: (seat, group) => {
            const s = stageRef.current;
            const seatObj = seat >= 0 ? s?.h?.seats[seat] : null;
            if (s?.h?.by === 'domain') propsRef.current.onTab(seatObj ? seatObj.key : null);
            propsRef.current.onFocusGroups(seatObj?.name ?? null, seatObj ? seatObj.groups.map((g) => g.name) : []);
            void group;
          },
          onSelect: (slug) => propsRef.current.onSelect(slug),
          onSeatOpen: (seat) => {
            const so = stageRef.current?.h?.seats[seat];
            if (so) propsRef.current.onSeatOpen(so.kind, so.ref, so.name);
          },
          onHover: (i) => overlayRef.current?.hover(i),
          onCursor: (i) => overlayRef.current?.cursor(i),
          onRing: (i, ms) => overlayRef.current?.ring(i, ms),
          onGrow: (leaf) => {
            setCount(stageRef.current?.visibleLeaves() ?? null);
            if (leaf) setNewest({ name: leaf.name, when: 'just now' });
          },
          onReplay: (r) => {
            setReplay(r.active ? r : null);
            propsRef.current.onReplay(r);
            if (!r.active) refreshLabels();
          },
        },
      });
      stageRef.current = stage;
      overlayRef.current = new SkillsOverlay(
        { card: cardEl.current!, lean: leanEl.current!, chip: chipEl.current!, chipName: chipName.current!, chipPath: chipPath.current!, chipMeta: chipMeta.current!, ring: ringEl.current!, rings: ringsEl.current! },
        stage,
        chipInfo,
      );
      unhook = installSkillsHooks(() => stageRef.current);
      // The scene comes a frame after the engine: the context and programs in one frame, the layout and the first draw in the next.
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (stageRef.current !== stage) return;
        const first = propsRef.current.payload ?? payload;
        lastPayload.current = first;
        const pr = propsRef.current.prefs;
        stage.load(first, { layout: pr.layout, groupBy: pr.groupBy }, 'entrance');
        if (propsRef.current.query) stage.setQuery(propsRef.current.query);
        setCount(stage.h?.leaves ?? 0);
        refreshLabels(true);
        if (propsRef.current.deepReplay !== null) {
          void propsRef.current.loadTimeline().then((t) => {
            if (stageRef.current === stage) stage.enterReplay(t, propsRef.current.deepReplay ?? undefined);
          });
        }
      });
    };
    return () => {
      if (raf) cancelAnimationFrame(raf);
      unhook();
      overlayRef.current?.destroy();
      overlayRef.current = null;
      stageRef.current?.destroy();
      stageRef.current = null;
    };
    // The stage lives as long as the card has data; later payloads go through update().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // New data: growth (the stage diffs it), and the counts.
  React.useEffect(() => {
    const s = stageRef.current;
    // Before the first scene (its load runs a frame after the engine), the load takes the latest payload itself.
    if (!s || !s.scene || !payload || payload === lastPayload.current) return;
    lastPayload.current = payload;
    s.update(payload);
    if (!s.replaying) setCount(s.visibleLeaves());
  }, [payload]);

  React.useEffect(() => {
    stageRef.current?.setPrefs({ layout: prefs.layout, groupBy: prefs.groupBy });
  }, [prefs.layout, prefs.groupBy]);

  React.useEffect(() => {
    stageRef.current?.setQuery(query);
  }, [query]);

  // The domain tabs and the tree stay in step both ways (domain grouping).
  React.useEffect(() => {
    const s = stageRef.current;
    if (!s?.h || s.h.by !== 'domain' || s.replaying) return;
    const cur = s.focusSeat >= 0 ? s.h.seats[s.focusSeat]?.key : null;
    if ((cur ?? null) !== tab) s.focusKey(tab);
  }, [tab]);

  React.useEffect(
    () => () => {
      if (labelTimer.current) clearTimeout(labelTimer.current);
    },
    [],
  );

  const newestNode = React.useMemo(() => (payload ? newestSkill(payload) : null), [payload]);
  const newestLine = newest ?? (newestNode ? { name: newestNode.label, when: firstSeen(newestNode) } : null);
  const caption = labels.caption;
  const orbShown = state === 'empty' || labels.core.shown;
  const coreX = state === 'empty' ? '50%' : `${labels.core.x}px`;
  const coreY = state === 'empty' ? '42%' : `${labels.core.y}px`;

  const startReplay = async (opts: { progress?: number; play: boolean }) => {
    const s = stageRef.current;
    if (!s) return;
    const t = await props.loadTimeline();
    if (stageRef.current !== s) return;
    if (!s.replaying) s.enterReplay(t);
    if (opts.progress !== undefined) s.seek(opts.progress);
    if (opts.play) s.play();
  };

  return (
    <div ref={cardEl} className="sk-card-inner" style={{ height }} data-state={state}>
      <div ref={leanEl} className="sk-lean">
        <div ref={hostEl} className="sk-host" data-testid="skills-stage" data-replay={replay ? (replay.playing ? 'playing' : 'paused') : undefined} />
        <div className="sk-labels" data-on={labelsOn ? '' : undefined} aria-hidden>
          {labels.items.map((l) => (
            <SkillLabel key={l.id} label={l} />
          ))}
        </div>
        <div ref={ringsEl} className="sk-rings" aria-hidden />
        <div ref={ringEl} className="sk-cursor" hidden aria-hidden data-testid="skills-cursor" />
      </div>
      {orbShown ? (
        <div className="sk-orb" style={{ left: coreX, top: coreY }} data-testid="skills-orb" data-kg-part="orb">
          {/* W07-05: the kit Orb's face (L-W06-1), frosted because it sits over the turning tree. */}
          <Orb className="sk-orb-face" size={96} data-orb-face="" aria-hidden />
          <div className="sk-orb-caption" data-testid="skills-orb-caption">
            {state === 'empty' ? (
              <>
                <DotNumber value={0} label="0 skills" />
                <Small>skills</Small>
              </>
            ) : (
              <>
                <div className="sk-orb-count">
                  {count !== null ? <CountUp value={count.toLocaleString('en-US')} duration={750} data-testid="skills-orb-count" data-value={count} /> : null}
                  <span>{caption.replace(/^[\d,]+ /, ' ')}</span>
                </div>
                {newestLine ? (
                  <Muted className="sk-orb-newest" data-testid="skills-orb-newest">
                    Newest: {newestLine.name}
                    {newestLine.when ? `, ${newestLine.when}` : ''}
                  </Muted>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
      {state === 'empty' ? (
        <div className="sk-empty-actions" data-testid="skills-card-empty">
          <SkillsActions />
        </div>
      ) : null}
      {state === 'loading' ? <Muted className="sk-card-note">Loading the tree</Muted> : null}
      {state === 'error' ? <div className="sk-card-note">{props.error}</div> : null}
      {labels.more.map((m) => (
        <Button key={m.seat} size="compact" variant="ghost" className="sk-more" style={{ left: m.x, top: m.y - 9, width: m.w }} onClick={() => props.onMore(m.domain)} data-testid="skills-more">
          +{m.n} more
        </Button>
      ))}
      <div ref={chipEl} className="sk-chip glass-float" hidden role="status" data-testid="skills-chip">
        <div ref={chipName} className="sk-chip-name" />
        <div ref={chipPath} className="sk-chip-path" />
        <div ref={chipMeta} className="sk-chip-meta" />
      </div>
      {state === 'ready' ? <ReplayBar replay={replay} onStart={(o) => void startReplay(o)} stage={() => stageRef.current} /> : null}
    </div>
  );
}

function SkillLabel({ label: l }: { label: Label }) {
  if (l.kind === 'leaf') {
    const a = l.angle ?? 0;
    const flip = Math.cos(a) < 0;
    const deg = (flip ? a + Math.PI : a) * (180 / Math.PI);
    return (
      <span className="sk-label sk-label-leaf" data-flip={flip ? '' : undefined} style={{ transform: `translate(${l.x}px, ${l.y}px) rotate(${deg.toFixed(1)}deg)` }} data-testid="skills-label" data-kind="leaf">
        {l.text}
      </span>
    );
  }
  if (l.kind === 'column') {
    return (
      <span className="sk-label sk-label-column" style={{ transform: `translate(${l.x + 10}px, ${l.y}px) translateY(-50%)` }} data-testid="skills-label" data-kind="seat">
        {l.text}
        <Badge variant="outline" className="sk-label-count">
          {l.count}
        </Badge>
      </span>
    );
  }
  const side = l.kind === 'seat' ? Math.cos(l.angle ?? 0) : 1;
  return (
    <span
      className={l.kind === 'seat' ? 'sk-label sk-label-seat' : 'sk-label sk-label-group'}
      data-side={side < -0.2 ? 'left' : side > 0.2 ? 'right' : 'mid'}
      style={{ transform: `translate(${l.x}px, ${l.y}px)` }}
      data-testid="skills-label"
      data-kind={l.kind}
    >
      {l.text}
      {l.kind === 'seat' ? (
        <Badge variant="outline" className="sk-label-count">
          {l.count}
        </Badge>
      ) : null}
    </span>
  );
}

const SPEEDS: ReplaySpeed[] = [1, 2, 4];

/** The replay bar (§4): a floating pill at the card's bottom left. Play or Pause, the scrubber with month marks, the date, the speed. */
function ReplayBar({ replay, onStart, stage }: { replay: ReplayState | null; onStart: (o: { play: boolean }) => void; stage: () => SkillsStage | null }) {
  const start = replay?.start ?? 0;
  const end = replay?.end ?? 0;
  const marks = React.useMemo(() => (end > start ? monthMarks({ start, end }, 8).map((m) => ({ value: Math.round(m.value * 1000), label: m.label })) : []), [start, end]);
  const active = !!replay;
  const value = active ? Math.round(replay.progress * 1000) : 1000;
  // At rest the bar is just Play and its name, clear of the tree; the scrubber, the date and the speed come with the replay.
  return (
    <div className="sk-replay glass-float" data-testid="skills-replay" data-state={active ? (replay.playing ? 'playing' : 'paused') : 'live'}>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={active && replay.playing ? 'Pause the replay' : 'Watch it grow'}
        onClick={() => {
          const s = stage();
          if (!active) onStart({ play: true });
          else if (replay.playing) s?.pause();
          else s?.play();
        }}
        data-testid="skills-replay-play"
      >
        {active && replay.playing ? <Pause /> : <Play />}
      </Button>
      {active ? (
        <>
          <Slider
            className="sk-replay-slider"
            aria-label="Replay date"
            min={0}
            max={1000}
            step={1}
            value={[value]}
            marks={marks}
            formatValue={(v) => dateLabel(replay.start + (v / 1000) * (replay.end - replay.start))}
            onValueChange={(v) => {
              const p = (Array.isArray(v) ? (v[0] as number) : (v as number)) / 1000;
              const s = stage();
              if (!s) return;
              s.pause();
              s.seek(p);
            }}
            data-testid="skills-replay-scrubber"
          />
          <span className="sk-replay-date" data-testid="skills-replay-date">
            {dateLabel(replay.date)}
          </span>
          <ToggleGroup
            size="sm"
            value={[String(replay.speed)]}
            onValueChange={(v) => {
              const sp = Number(v[0]) as ReplaySpeed;
              if (SPEEDS.includes(sp)) stage()?.setSpeed(sp);
            }}
            aria-label="Replay speed"
          >
            {SPEEDS.map((sp) => (
              <ToggleGroupItem key={sp} value={String(sp)} data-testid={`skills-replay-speed-${sp}`}>
                {sp}x
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </>
      ) : (
        <span className="sk-replay-date" data-testid="skills-replay-date">
          Watch it grow
        </span>
      )}
      {active ? (
        <Button size="icon-sm" variant="ghost" aria-label="Back to live" onClick={() => stage()?.exitReplay()} data-testid="skills-replay-live">
          <History />
        </Button>
      ) : null}
    </div>
  );
}

export { domainOf, groupNameOf, str };
export type { GraphNode };
