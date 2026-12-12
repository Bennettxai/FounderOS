/**
 * The Instrument stage (spec/v3/workstreams/B-brain.md §5, §7, §8): the
 * Brain drawn as a bearing dial, as the /brain page's first region and as a
 * `brain` window's body. One WebGL2 context (the Canvas 2D fallback when
 * there is none, B-13); type and plates on a 2D overlay; DOM only for the
 * controls a person clicks or tabs to (plates, chevrons, the skill card) and
 * for screen readers.
 *
 * React renders on level changes only: a hover, a lock-on, a pulse or the
 * sweep never commits (B §15: 0 commits in 5 s idle and a 20-node hover
 * sweep). The frame loop runs while something moves, and stops when the
 * stage is off screen, hidden, or Calm and settled.
 */
import * as React from 'react';
import { HOOKS, installStats, readHookOptions } from '../../graph/scene/hooks';
import { useReducedMotionNow } from '../../graph/engine/reduced-motion';
import { subscribeK6, type K6Status } from '../api/events';
import { InstrumentCanvas2D } from '../gl/canvas2d';
import { InstrumentGL, type FrameStats, type View } from '../gl/renderer';
import type { LabelMode } from '../layout/dial';
import type { FxSkill, K6Event, Model } from '../model';
import { readInstrumentColours } from '../tokens';
import { InstrumentController, type Level, type Target } from './controller';
import { SkillCard } from './card';
import './stage.css';

type Renderer = (InstrumentGL | InstrumentCanvas2D) & { render(views: View[], t: number): FrameStats };

export type StageHandle = {
  /** The last drawn frame as an image (C's capture() for a demoted window, B-67). */
  capture(): { url: string; w: number; h: number } | null;
  level(): Level;
  /** Feed a K6 event (Replay, tests). */
  feed(e: K6Event): void;
};

export type OeStatus = { state: 'live' | 'snapshot' | 'down' | 'none'; ageNote?: string };

export type InstrumentStageProps = {
  model: Model | null;
  mode: 'page' | 'window';
  /** The level and department to open at (deep links, window props). */
  initialLevel?: Level;
  initialDeptId?: string | null;
  calm: boolean;
  onCalm?: (v: boolean) => void;
  showAll?: boolean;
  onShowAll?: (v: boolean) => void;
  /** After every level change (the page writes the deep link; a window saves its props). */
  onLevel?: (level: Level, deptId: string | null) => void;
  /** Start on the skill card (§7.7): A owns the chat; B only hands off. */
  onStart?: (skill: FxSkill) => void;
  /** Edit skill on the card. */
  skillHref?: (skill: FxSkill) => string;
  /** The window's "Open page" plate. */
  onOpenPage?: () => void;
  /** Subscribe to K6 (live pulses and the sweep). */
  events?: boolean;
  /** node.* and graph.changed: refetch the graph. */
  onRefetch?: () => void;
  oe?: OeStatus;
  labels?: LabelMode;
  /** Draw nothing live (a window that isn't the canvas's live Brain); the frozen image shows instead. */
  frozen?: { url: string } | null;
  /** The Replay plate (page and window, L1 and L3). */
  onReplay?: () => void;
  /** Extra DOM over the stage (Replay's date and scrubber). */
  children?: React.ReactNode;
  className?: string;
  'aria-label'?: string;
};

type Ui = { level: Level; slot: number; card: string | null; renderer: 'webgl2' | '2d' | null; events: K6Status | null };

let sessionEntered = false;

export const InstrumentStage = React.forwardRef<StageHandle, InstrumentStageProps>(function InstrumentStage(props, ref) {
  const { model, mode } = props;
  const box = React.useRef<HTMLDivElement>(null);
  const host = React.useRef<HTMLDivElement>(null);
  const glRef = React.useRef<HTMLCanvasElement | null>(null);
  const ctlRef = React.useRef<InstrumentController | null>(null);
  const rendRef = React.useRef<Renderer | null>(null);
  const propsRef = React.useRef(props);
  propsRef.current = props;
  const reduced = useReducedMotionNow();
  const calm = props.calm || reduced;
  const [ui, setUi] = React.useState<Ui>({ level: props.initialLevel ?? 'dial', slot: 0, card: null, renderer: null, events: null });
  const [srTick, setSrTick] = React.useState(0);
  const hookOpts = React.useMemo(() => readHookOptions(), []);
  const frozenClock = React.useRef<number | null>(hookOpts.frozenTime);
  const visible = React.useRef(true);
  const raf = React.useRef(0);
  const stats = React.useRef({ frames: 0, blankFrames: 0, cpu: [] as number[] });

  const clock = React.useCallback(() => frozenClock.current ?? performance.now(), []);

  // ---------------------------------------------------------------- the loop

  const draw = React.useCallback(() => {
    const ctl = ctlRef.current;
    const r = rendRef.current;
    if (!ctl || !r || !r.cssW) return false;
    const t0 = performance.now();
    const now = clock();
    const res = ctl.frame(now);
    const st = r.render(res.views, now);
    r.pollTimers?.();
    const s = stats.current;
    s.frames++;
    if (res.blank && res.transition) s.blankFrames++;
    if (HOOKS) {
      s.cpu.push(performance.now() - t0);
      const k = installStats();
      if (k) {
        k.frames++;
        k.cpu.push(performance.now() - t0);
        k.drawCalls = st.drawCalls;
        k.instances = st.instances;
        k.uniformWrites = st.uniformWrites;
        k.uniformWritesMax = Math.max(k.uniformWritesMax, st.uniformWrites);
        k.drawCallsMax = Math.max(k.drawCallsMax, st.drawCalls);
        k.renderer = r instanceof InstrumentCanvas2D ? '2d' : 'webgl2';
        if (r.gpuMs.length) k.gpu.push(...r.gpuMs.splice(0));
        const x = k as typeof k & { level: Level; sweepActive: boolean; creatures: number; pulses: number; blankFrames: number };
        x.level = ctl.level;
        x.sweepActive = ctl.sweepActive;
        x.creatures = res.creatures;
        x.pulses = res.pulses;
        x.blankFrames = s.blankFrames;
      }
    }
    return res.animating && (!ctl.calm || ctl.busy(now));
  }, [clock]);

  const schedule = React.useCallback(() => {
    if (raf.current || frozenClock.current !== null) {
      if (frozenClock.current !== null) draw();
      return;
    }
    raf.current = requestAnimationFrame(function tick() {
      raf.current = 0;
      const more = draw();
      if (more && visible.current && !document.hidden) raf.current = requestAnimationFrame(tick);
    });
  }, [draw]);

  // ---------------------------------------------------------------- mount: renderer and controller

  React.useLayoutEffect(() => {
    const el = box.current!;
    // The canvases live outside React's tree (the fallback swaps the GL one), in a host React never reconciles.
    const gl = document.createElement('canvas');
    const ov = document.createElement('canvas');
    const hostEl = host.current!;
    hostEl.append(gl, ov);
    glRef.current = gl;
    const colours = readInstrumentColours((model?.depts ?? []).map((d) => d.colour_token));
    let r: Renderer;
    const force2d = hookOpts.renderer === '2d';
    try {
      if (force2d) throw new Error('forced 2d');
      r = new InstrumentGL(gl, ov, colours) as Renderer;
    } catch {
      // A context-less canvas can still take a 2D context: swap in a fresh one.
      const c2 = document.createElement('canvas');
      gl.replaceWith(c2);
      glRef.current = c2;
      r = new InstrumentCanvas2D(c2, ov, colours) as Renderer;
    }
    rendRef.current = r;
    const rect = el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const ctl = new InstrumentController({ colours, measure: (t, s, f, k) => r.measure(t, s, f, k), dpr, W: Math.max(1, rect.width), H: Math.max(1, rect.height), labels: props.labels });
    ctl.calm = calm;
    ctlRef.current = ctl;
    r.resize(Math.max(1, rect.width), Math.max(1, rect.height), dpr);
    setUi((u) => ({ ...u, renderer: r instanceof InstrumentCanvas2D ? '2d' : 'webgl2' }));
    // A lost context switches to the 2D fallback within a frame, keeping the level and lock-on (B-13).
    const onLost = (e: Event) => {
      e.preventDefault();
      const c2 = document.createElement('canvas');
      const cur = glRef.current!;
      cur.replaceWith(c2);
      glRef.current = c2;
      const nr = new InstrumentCanvas2D(c2, ov, ctl.colours) as Renderer;
      nr.resize(ctl.W, ctl.H, ctl.dpr);
      rendRef.current = nr;
      setUi((u) => ({ ...u, renderer: '2d' }));
      draw();
    };
    gl.addEventListener('webglcontextlost', onLost);
    return () => {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      gl.removeEventListener('webglcontextlost', onLost);
      rendRef.current?.dispose();
      // Give the context back now (B's contexts per page stay at 3 or fewer, B-67).
      const r0 = rendRef.current;
      if (r0 instanceof InstrumentGL) r0.gl.getExtension('WEBGL_lose_context')?.loseContext();
      rendRef.current = null;
      ctlRef.current = null;
      hostEl.replaceChildren();
    };
    // One renderer per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The model: the first one opens at the deep link and plays the entrance (first visit per session) or a crossfade.
  const opened = React.useRef(false);
  React.useEffect(() => {
    const ctl = ctlRef.current;
    if (!ctl || !model) return;
    const first = !opened.current;
    if (first && model.depts.length) {
      // Department colours can come from the payload's colour_token: read once with them.
      const c = readInstrumentColours(model.depts.map((d) => d.colour_token));
      ctl.setColours(c);
      if (rendRef.current) rendRef.current.colours = c;
    }
    ctl.setModel(model);
    if (first && model.depts.length) {
      opened.current = true;
      const now = clock();
      const lvl = props.initialLevel ?? 'dial';
      const slot = props.initialDeptId ? model.depts.findIndex((d) => d.id === props.initialDeptId) : -1;
      if (lvl === 'department' && slot >= 0) {
        ctl.calm = true; // land there without the dive
        ctl.enterDepartment(slot, now);
        ctl.calm = calm;
      } else if (lvl === 'documents') {
        ctl.calm = true;
        ctl.enterCore(now);
        ctl.calm = calm;
      }
      // A frozen clock (kgTime) skips the entrance unless the spec asks for it (kgEntrance=1, test builds only).
      const wantEntrance = frozenClock.current === null || (HOOKS && new URLSearchParams(location.search).get('kgEntrance') === '1');
      if (!calm && wantEntrance && mode === 'page') ctl.entrance = { t0: now, mode: sessionEntered ? 'fade' : 'draw' };
      sessionEntered = true;
      setUi((u) => ({ ...u, level: ctl.level, slot: ctl.slot }));
      if (ctl.entrance?.mode === 'fade' && box.current) box.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
    }
    schedule();
    setSrTick((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  React.useEffect(() => {
    const ctl = ctlRef.current;
    if (!ctl) return;
    ctl.setCalm(calm, clock());
    schedule();
  }, [calm, clock, schedule]);

  React.useEffect(() => {
    const ctl = ctlRef.current;
    if (!ctl) return;
    ctl.setShowAll(!!props.showAll);
    schedule();
  }, [props.showAll, schedule]);

  React.useEffect(() => {
    const ctl = ctlRef.current;
    if (!ctl || !props.oe) return;
    ctl.oe = { state: props.oe.state, note: props.oe.ageNote };
    ctl.invalidate();
    schedule();
  }, [props.oe, schedule]);

  // Size: resize and draw in the same callback, so a resize never shows a blank frame.
  React.useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => {
      const r = rendRef.current;
      const ctl = ctlRef.current;
      if (!r || !ctl) return;
      const rect = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (w === r.cssW && h === r.cssH && dpr === r.dpr) return;
      r.resize(w, h, dpr);
      ctl.setSize(w, h, dpr, propsRef.current.labels);
      draw();
      schedule();
    });
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => {
      visible.current = e.isIntersecting;
      if (e.isIntersecting) schedule();
    });
    io.observe(el);
    const onVis = () => !document.hidden && schedule();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [draw, schedule]);

  // K6: live events only.
  React.useEffect(() => {
    if (!props.events) return;
    return subscribeK6(
      (e) => {
        const ctl = ctlRef.current;
        if (!ctl) return;
        if (ctl.feed(e, clock()) === 'refetch') propsRef.current.onRefetch?.();
        schedule();
      },
      (s) => setUi((u) => (u.events === s ? u : { ...u, events: s })),
    );
  }, [props.events, clock, schedule]);

  // ---------------------------------------------------------------- moves

  const sync = React.useCallback(() => {
    const ctl = ctlRef.current;
    if (!ctl) return;
    setUi((u) => (u.level === ctl.level && u.slot === ctl.slot && u.card === ctl.card ? u : { ...u, level: ctl.level, slot: ctl.slot, card: ctl.card }));
    setSrTick((n) => n + 1);
    const d = ctl.model?.depts[ctl.slot];
    propsRef.current.onLevel?.(ctl.level, ctl.level === 'department' ? (d?.id ?? null) : null);
    schedule();
  }, [schedule]);

  const act = React.useCallback(
    (fn: (ctl: InstrumentController, now: number) => void) => {
      const ctl = ctlRef.current;
      if (!ctl) return;
      fn(ctl, clock());
      sync();
    },
    [clock, sync],
  );

  const cardW = () => ((ctlRef.current?.W ?? 0) >= 1000 ? 376 : 0);

  const pick = React.useCallback(
    (t: Target | null) =>
      act((ctl, now) => {
        if (!t) {
          if (ctl.card) ctl.openCard(null, now);
          else ctl.lockOn(null, now);
          return;
        }
        if (ctl.level === 'dial') {
          if (t.kind === 'core') ctl.enterCore(now);
          else if (t.kind === 'sector') ctl.enterDepartment(t.slot, now);
          else ctl.lockOn(t, now);
        } else if (ctl.level === 'department') {
          if (t.kind === 'skill') ctl.openCard(t.id, now, cardW());
          else ctl.lockOn(t, now);
        } else if (t.kind === 'core') ctl.back(now);
      }),
    [act],
  );

  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const ctl = ctlRef.current;
    if (!ctl || e.pointerType === 'touch') return;
    const p = local(e);
    const t = ctl.hit(p.x, p.y);
    if (ctl.setHover(t, clock())) {
      box.current!.style.cursor = t ? 'pointer' : '';
      schedule();
    }
  };
  const onPointerLeave = () => {
    const ctl = ctlRef.current;
    if (ctl?.setHover(null, clock())) {
      box.current!.style.cursor = '';
      schedule();
    }
  };
  const onClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, a, [data-in-dom]')) return;
    const ctl = ctlRef.current;
    if (!ctl) return;
    const p = local(e);
    pick(ctl.hit(p.x, p.y));
  };

  // L3 zoom (§5.3): Ctrl+wheel and pinch (Chrome sends pinch as Ctrl+wheel); plain wheel still scrolls the page.
  React.useEffect(() => {
    const el = box.current!;
    const onWheel = (e: WheelEvent) => {
      const ctl = ctlRef.current;
      if (!ctl || ctl.level !== 'documents' || !e.ctrlKey) return;
      e.preventDefault();
      const p = local(e);
      ctl.zoomBy(Math.exp(-e.deltaY * 0.01), p.x, p.y);
      schedule();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [schedule]);

  // ---------------------------------------------------------------- keys (B-69): one tab stop

  const kbd = React.useRef<{ slot: number; idx: number }>({ slot: -1, idx: -1 });
  const onKeyDown = (e: React.KeyboardEvent) => {
    const ctl = ctlRef.current;
    const m = ctl?.model;
    if (!ctl || !m || !m.depts.length) return;
    if ((e.target as HTMLElement) !== box.current) return;
    const now = clock();
    const N = m.depts.length;
    const k = kbd.current;
    let handled = true;
    if (e.key === 'Escape') {
      // The Esc ladder: lock-on, card, level, home.
      if (ctl.card) ctl.openCard(null, now);
      else if (ctl.lock) ctl.lockOn(null, now);
      else if (ctl.level !== 'dial') ctl.back(now);
      else {
        handled = false;
        box.current?.blur();
      }
    } else if (ctl.level === 'dial') {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        k.slot = k.slot < 0 ? 0 : (k.slot + (e.key === 'ArrowRight' ? 1 : N - 1)) % N;
        k.idx = -1;
        ctl.lockOn(ctl.sectorTarget(k.slot), now);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const L = ctl.dial()!;
        const slot = k.slot < 0 ? 0 : k.slot;
        const list = [
          ...L.creatures.filter((c) => c.dept.slot === slot).map((c) => ({ kind: 'creature' as const, id: c.agent.id, x: c.x, y: c.y, r: c.r, slot, agent: c.agent })),
          ...L.skills.filter((s) => s.dept.slot === slot).map((s) => ({ kind: 'skill' as const, id: s.skill.id, x: s.x, y: s.y, r: 3.5, slot, skill: s.skill })),
        ];
        if (list.length) {
          k.slot = slot;
          k.idx = (k.idx + (e.key === 'ArrowDown' ? 1 : list.length - 1) + (k.idx < 0 && e.key === 'ArrowUp' ? 1 : 0)) % list.length;
          ctl.lockOn(list[k.idx], now);
        }
      } else if (e.key === 'Enter' || e.key === ' ') {
        const lk = ctl.lock;
        if (lk && 'slot' in lk) ctl.enterDepartment(lk.slot, now);
        else if (k.slot >= 0) ctl.enterDepartment(k.slot, now);
        else ctl.enterCore(now);
      } else if (e.key === 'Home' || e.key === '0') {
        ctl.enterCore(now);
      } else handled = false;
    } else if (ctl.level === 'department') {
      const T = ctl.tree()!;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') ctl.neighbour(e.key === 'ArrowRight' ? 1 : -1, now);
      else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && T.skills.length) {
        k.idx = (k.idx + (e.key === 'ArrowDown' ? 1 : T.skills.length - 1)) % T.skills.length;
        const s = T.skills[Math.max(0, k.idx)];
        ctl.lockOn({ kind: 'skill', id: s.skill.id, x: s.x, y: s.y, r: 4.5, slot: ctl.slot, skill: s.skill }, now);
      } else if ((e.key === 'Enter' || e.key === ' ') && ctl.lock?.kind === 'skill') ctl.openCard(ctl.lock.id, now, cardW());
      else handled = false;
    } else {
      if (e.key === '+' || e.key === '=') ctl.zoomBy(2, ctl.W / 2, ctl.H / 2);
      else if (e.key === '-' || e.key === '_') ctl.zoomBy(0.5, ctl.W / 2, ctl.H / 2);
      else handled = false;
    }
    if (handled) {
      e.preventDefault();
      sync();
    }
  };

  // ---------------------------------------------------------------- the handle and test hooks

  const capture = React.useCallback(() => {
    const r = rendRef.current;
    if (!r || !r.cssW) return null;
    draw();
    const c = document.createElement('canvas');
    c.width = r.canvas.width;
    c.height = r.canvas.height;
    const g = c.getContext('2d')!;
    // Read in the same task as the draw: a GL canvas keeps no drawing buffer after it.
    g.drawImage(r.canvas, 0, 0);
    g.drawImage(r.overlay, 0, 0);
    return { url: c.toDataURL('image/png'), w: r.cssW, h: r.cssH };
  }, [draw]);

  React.useImperativeHandle(ref, () => ({
    capture,
    level: () => ctlRef.current?.level ?? 'dial',
    feed: (e) => {
      const ctl = ctlRef.current;
      if (!ctl) return;
      if (ctl.feed(e, clock()) === 'refetch') propsRef.current.onRefetch?.();
      schedule();
    },
  }));

  React.useEffect(() => {
    if (!HOOKS) return;
    const api = makeTestApi(ctlRef, rendRef, stats, frozenClock, draw, schedule, sync, capture);
    (window as unknown as { __instrument?: unknown }).__instrument = api;
    return () => {
      if ((window as unknown as { __instrument?: unknown }).__instrument === api) delete (window as unknown as { __instrument?: unknown }).__instrument;
    };
  }, [draw, schedule, sync, capture]);

  // ---------------------------------------------------------------- DOM

  const ctl = ctlRef.current;
  const m = model;
  const dept = m?.depts[ui.slot];
  const N = m?.depts.length ?? 0;
  const prev = m && N > 1 ? m.depts[(ui.slot + N - 1) % N] : null;
  const next = m && N > 1 ? m.depts[(ui.slot + 1) % N] : null;
  const sr = React.useMemo(() => ctlRef.current?.srRows() ?? null, [srTick, ui.level, ui.slot]); // eslint-disable-line react-hooks/exhaustive-deps
  const narrow = (ctl?.W ?? 1000) < 600;
  const tiny = (ctl?.W ?? 1000) < 320 || (ctl?.H ?? 1000) < 320;
  const cardSkill = ui.card && dept ? dept.skills.find((s) => s.id === ui.card) : null;

  return (
    <div
      ref={box}
      className={`in-stage ${props.className ?? ''}`}
      data-fos-stage="instrument"
      data-testid="instrument-stage"
      data-mode={mode}
      data-level={ui.level}
      data-renderer={ui.renderer ?? undefined}
      data-calm={calm ? '' : undefined}
      data-events={ui.events ?? undefined}
      tabIndex={0}
      role="application"
      aria-roledescription="Brain instrument"
      aria-label={props['aria-label'] ?? 'Brain. Arrow keys move between departments and nodes, Enter opens, Escape goes back.'}
      aria-describedby="in-sr-caption"
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <div ref={host} className="in-host" aria-hidden="true" />
      {props.frozen ? <img className="in-frozen" src={props.frozen.url} alt="" aria-hidden="true" /> : null}

      {ui.level === 'department' && dept ? (
        <>
          <button type="button" className="in-plate in-back" data-testid="instrument-back" onClick={() => act((c, now) => c.back(now))}>
            ‹&nbsp;&nbsp;All departments
          </button>
          {!narrow && prev && next ? (
            <>
              <button
                type="button"
                className="in-plate in-chevron"
                data-side="prev"
                data-testid="instrument-prev"
                aria-label={`Previous department: ${prev.name}`}
                onClick={() => act((c, now) => c.neighbour(-1, now))}
              />
              <button
                type="button"
                className="in-plate in-chevron"
                data-side="next"
                data-testid="instrument-next"
                aria-label={`Next department: ${next.name}`}
                onClick={() => act((c, now) => c.neighbour(1, now))}
              />
            </>
          ) : null}
        </>
      ) : null}

      {ui.level === 'documents' && m ? (
        <>
          <button type="button" className="in-plate in-back" data-testid="instrument-back" onClick={() => act((c, now) => c.back(now))}>
            ‹&nbsp;&nbsp;All departments
          </button>
          <button type="button" className="in-plate in-cap" data-case="sentence" data-testid="instrument-cap" aria-pressed={!!props.showAll} onClick={() => props.onShowAll?.(!props.showAll)}>
            {ctl?.capCopy()}
          </button>
          <div className="in-zoom" data-in-dom="">
            <button type="button" className="in-plate" aria-label="Zoom in" data-testid="instrument-zoom-in" onClick={() => act((c) => c.zoomBy(2, c.W / 2, c.H / 2))}>
              +
            </button>
            <button type="button" className="in-plate" aria-label="Zoom out" data-testid="instrument-zoom-out" onClick={() => act((c) => c.zoomBy(0.5, c.W / 2, c.H / 2))}>
              −
            </button>
          </div>
        </>
      ) : null}

      {!tiny ? (
        <div className="in-tools" data-in-dom="">
          {ui.events === 'off' ? (
            <span className="in-plate" data-static="" data-testid="instrument-events-off">
              Live events off
            </span>
          ) : null}
          {props.onReplay && ui.level !== 'department' ? (
            <button type="button" className="in-plate" data-testid="instrument-replay" onClick={props.onReplay}>
              Replay the week
            </button>
          ) : null}
          {props.onCalm ? (
            <button type="button" className="in-plate" data-testid="instrument-calm" aria-pressed={props.calm} onClick={() => props.onCalm?.(!props.calm)}>
              Calm
            </button>
          ) : null}
          {props.onOpenPage ? (
            <button type="button" className="in-plate" data-testid="instrument-open-page" onClick={props.onOpenPage}>
              Open page
            </button>
          ) : null}
        </div>
      ) : null}

      {cardSkill && dept ? (
        <SkillCard
          skill={cardSkill}
          dept={dept}
          model={m!}
          sheet={(ctl?.W ?? 0) < 1000}
          onStart={props.onStart}
          editHref={props.skillHref?.(cardSkill)}
          onClose={() => act((c, now) => c.openCard(null, now))}
        />
      ) : null}

      {props.children}

      {sr ? (
        <table className="in-sr" data-testid="instrument-sr">
          <caption id="in-sr-caption">{sr.caption}</caption>
          <thead>
            <tr>
              {sr.head.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sr.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) =>
                  j === 0 ? (
                    <th key={j} scope="row">
                      {c}
                    </th>
                  ) : (
                    <td key={j}>{c}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <div className="in-sr" aria-live="polite" data-testid="instrument-live">
        {ui.level === 'dial' ? 'All departments' : ui.level === 'department' ? (dept ? `${dept.name} department` : '') : 'Documents by age'}
      </div>
    </div>
  );
});

/** The test API (test builds only, like __kgStats; stripped from a production dist). */
function makeTestApi(
  ctlRef: React.MutableRefObject<InstrumentController | null>,
  rendRef: React.MutableRefObject<Renderer | null>,
  stats: React.MutableRefObject<{ frames: number; blankFrames: number; cpu: number[] }>,
  frozen: React.MutableRefObject<number | null>,
  draw: () => boolean,
  schedule: () => void,
  sync: () => void,
  capture: () => { url: string } | null,
) {
  if (!HOOKS) return null;
  const ctl = () => ctlRef.current!;
  return {
    get ready() {
      return !!ctlRef.current?.model && !!rendRef.current;
    },
    level: () => ctl().level,
    slot: () => ctl().slot,
    rotation: () => ctl().rotation,
    renderer: () => (rendRef.current instanceof InstrumentCanvas2D ? '2d' : 'webgl2'),
    transition: () => ctl().transition?.kind ?? null,
    stats: () => ({ ...stats.current, ...(rendRef.current?.last ?? {}), sweepActive: ctl().sweepActive, pulses: ctl().pulses.length, overflow: ctl().overflow }),
    resetStats: () => {
      stats.current = { frames: 0, blankFrames: 0, cpu: [] };
    },
    /** Freeze the clock at t ms (and draw), or null to run it again. */
    setTime: (t: number | null) => {
      frozen.current = t;
      if (t === null) schedule();
      else draw();
    },
    draw: () => draw(),
    layout: () => {
      const L = ctl().dial();
      return L
        ? {
            R: L.R,
            coreR: L.coreR,
            creatures: L.creatures.map((c) => ({ id: c.agent.id, x: c.x, y: c.y, r: c.r, slot: c.dept.slot })),
            skills: L.skills.map((s) => ({ id: s.skill.id, x: s.x, y: s.y, slot: s.dept.slot })),
            sectors: L.sectors.map((s) => ({ slot: s.dept.slot, bearing: s.bearing })),
          }
        : null;
    },
    toScreen: (x: number, y: number) => ctl().toScreen({ x, y }, frozen.current ?? performance.now()),
    enter: (slot: number) => {
      ctl().enterDepartment(slot, frozen.current ?? performance.now());
      sync();
    },
    core: () => {
      ctl().enterCore(frozen.current ?? performance.now());
      sync();
    },
    back: () => {
      ctl().back(frozen.current ?? performance.now());
      sync();
    },
    lock: (kind: string, id: string) => {
      const c = ctl();
      const L = c.dial()!;
      const cr = L.creatures.find((x) => x.agent.id === id);
      const sk = L.skills.find((x) => x.skill.id === id);
      if (kind === 'creature' && cr) c.lockOn({ kind: 'creature', id, x: cr.x, y: cr.y, r: cr.r, slot: cr.dept.slot, agent: cr.agent }, frozen.current ?? performance.now());
      else if (kind === 'skill' && sk) c.lockOn({ kind: 'skill', id, x: sk.x, y: sk.y, r: 3.5, slot: sk.dept.slot, skill: sk.skill }, frozen.current ?? performance.now());
      sync();
    },
    hover: (id: string | null) => {
      const c = ctl();
      const L = c.dial()!;
      const cr = L.creatures.find((x) => x.agent.id === id);
      const sk = L.skills.find((x) => x.skill.id === id);
      const t = cr
        ? { kind: 'creature' as const, id: cr.agent.id, x: cr.x, y: cr.y, r: cr.r, slot: cr.dept.slot, agent: cr.agent }
        : sk
          ? { kind: 'skill' as const, id: sk.skill.id, x: sk.x, y: sk.y, r: 3.5, slot: sk.dept.slot, skill: sk.skill }
          : null;
      c.setHover(t, frozen.current ?? performance.now());
      schedule();
    },
    card: (skillId: string | null) => {
      ctl().openCard(skillId, frozen.current ?? performance.now(), ctl().W >= 1000 ? 376 : 0);
      sync();
    },
    /** Zoom L3 by f about a world point (default: the stage centre). */
    zoom: (f: number, wx?: number, wy?: number) => {
      const c = ctl();
      const p = wx === undefined || wy === undefined ? { x: c.W / 2, y: c.H / 2 } : c.toScreen({ x: wx, y: wy }, frozen.current ?? performance.now());
      c.zoomBy(f, p.x, p.y);
      sync();
    },
    feed: (e: K6Event) => {
      ctl().feed(e, frozen.current ?? performance.now());
      schedule();
    },
    loseContext: () => {
      const r = rendRef.current;
      if (!(r instanceof InstrumentGL)) return false;
      const ext = r.gl.getExtension('WEBGL_lose_context');
      ext?.loseContext();
      return !!ext;
    },
    capture: () => capture()?.url ?? null,
  };
}
