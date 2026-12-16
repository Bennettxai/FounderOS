import { Profiler, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { setActiveEngine } from '../active';
import { attachCamera } from '../camera/loop';
import { readingOrder, reveal, usableStage } from '../commands';
import type { CanvasEngine } from '../engine';
import { cancelGesture, gestureActive, type GuidePainter } from '../frame/gesture';
import { Frame } from '../frame/frame';
import { useUi, useWindowIds } from '../hooks';
import { handleKey, type KeyIntents } from '../keys/keymap';
import { ShortcutSheet } from '../keys/sheet';
import { overlaysStore, registeredOverlays } from '../kinds/registry';
import { stopGlide } from '../motion';
import { onPlane } from '../model';
import { boxOf, marqueeHits, marqueeSelection } from '../select/marquee';
import type { Point } from '../types';
import { DockStrip } from './dock';
import { gridPlacements, isTerminal, stackPlacements } from './grid';
import { WindowsList } from './windows-list';
import { GroupLayer } from './groups';
import { makeGuidePainter, paintMarquee } from './guides';
import { ZoomPill } from './zoom-pill';
import '../tokens.css';
import '../canvas.css';

/**
 * The canvas stage (C §3.1, §3.2): the plane (one transformed world), the
 * screen-space overlay (guides, marquee, registered overlays such as M's
 * cursors), the live region, the zoom pill and the dock strip. Input:
 *
 * - plain wheel and two-finger scroll pan; Ctrl or Cmd with the wheel, and
 *   pinch (a ctrlKey wheel), zoom about the pointer;
 * - background drag, middle drag and Space with drag pan;
 * - Shift drag on the background draws a marquee; a click on the
 *   background clears the selection;
 * - the keyboard map when the canvas (not a window's content) has focus.
 *
 * The Work page (C-60+) composes it with the top bar, the views, the
 * conductor bar and the Needs you tray.
 */
export type StageProps = {
  engine: CanvasEngine;
  /** Work page intents for keys that aren't the canvas's (§3.6). */
  intents?: KeyIntents;
  /** Focus view on a window (the frame's Focus button). */
  onFocusView?: (id: string) => void;
  onExitFocus?: () => void;
  /** Accessible name of the stage region. */
  label?: string;
  zoomPill?: boolean;
  dock?: boolean;
  /**
   * The Work page's view (C §3.11). `grid` lays every window on the plane
   * out in an even grid in screen space, by per-window transforms with the
   * camera held at identity; no DOM node moves and nothing is an op.
   * Focus uses a single pane. Stack is a temporary view inside Space.
   */
  view?: 'space' | 'grid' | 'focus' | 'chat';
  children?: ReactNode;
  className?: string;
};

export function CanvasStage({ engine, intents, onFocusView, onExitFocus, label = 'Canvas', zoomPill = true, dock = true, view = 'space', children, className }: StageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const guidesRef = useRef<SVGSVGElement>(null);
  const marqueeRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const ids = useWindowIds(engine);
  const [sheet, setSheet] = useState(false);
  const [stack, setStack] = useState<'stack' | 'focus' | null>(null);
  const subscribe = useCallback((l: () => void) => engine.subscribeAnyWindow(l), [engine]);
  const canStack = useSyncExternalStore(subscribe, () => engine.windows().some((w) => onPlane(w) && isTerminal(w)));
  const focusedId = useUi(engine, (u) => stack || view === 'focus' ? u.focusedId : null);
  const focused = focusedId && engine.getWindow(focusedId);
  // A change of view or a request to show a different kind of window leaves the temporary stack.
  if (stack && (view !== 'space' || !canStack || (focused && !isTerminal(focused)))) setStack(null);
  const layout = view === 'grid' || view === 'focus' ? view : stack;
  const soloId = layout === 'focus' ? focusedId : null;
  const leaveStack = useCallback(() => setStack((mode) => mode === 'focus' ? 'stack' : null), []);
  const back = stack ? leaveStack : view === 'focus' ? onExitFocus : undefined;
  const startStack = () => {
    const terminals = readingOrder(engine).filter(isTerminal);
    const first = terminals.find((w) => w.id === engine.getUi().focusedId) ?? terminals[0];
    if (!first) return;
    stageRef.current?.focus({ preventScroll: true });
    engine.setFocus(first.id);
    setStack('stack');
  };
  const focusView = useCallback((id: string) => {
    engine.setFocus(id, { active: true });
    if (stack) setStack(stack === 'focus' ? 'stack' : 'focus');
    else if (view === 'focus') onExitFocus?.();
    else onFocusView?.(id);
  }, [engine, stack, view, onFocusView, onExitFocus]);
  useSyncExternalStore(overlaysStore.subscribe, overlaysStore.snapshot);
  const painter = useRef<GuidePainter | null>(null);
  const paintGuides = useCallback<GuidePainter>(
    (g) => {
      if (!painter.current && guidesRef.current) painter.current = makeGuidePainter(guidesRef.current, engine.camera);
      painter.current?.(g);
    },
    [engine],
  );

  // Wire the engine to the DOM; the camera loop and the stage size.
  useLayoutEffect(() => {
    const stage = stageRef.current!;
    const world = worldRef.current!;
    engine.attachDom({ stage, world, liveRegion: liveRef.current });
    const measure = () => {
      const r = stage.getBoundingClientRect();
      engine.camera.setViewport(r.width, r.height);
      engine.scheduleLod();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    const detach = attachCamera(engine.camera, world, undefined, () => engine.hasScreenLayout());
    engine.setRevealHook((id) => void reveal(engine, id));
    setActiveEngine(engine);
    engine.scheduleLod();
    return () => {
      cancelGesture();
      ro.disconnect();
      detach();
      engine.setRevealHook(null);
      engine.attachDom({ stage: null, world: null, liveRegion: null });
      setActiveEngine(null);
    };
  }, [engine]);

  // Recompute screen placements from live windows. Leaving the view reveals even remote edits made meanwhile.
  useLayoutEffect(() => {
    if (!layout) return;
    const stage = stageRef.current!;
    let queued = 0;
    const lay = () => {
      queued = 0;
      const area = usableStage(engine);
      let wins = readingOrder(engine);
      if (stack) wins = wins.filter(isTerminal);
      if (layout === 'focus') {
        const selected = soloId ?? engine.selectedIds()[0];
        const target = wins.find((w) => w.id === selected) ?? wins[0];
        wins = target ? [target] : [];
      }
      const placed = layout === 'grid'
        ? gridPlacements(wins, area)
        : stackPlacements(wins.map((w) => ({ id: w.id, min: engine.sizeLimits(w).min })), area);
      engine.setScreenLayout((w) => placed.get(w.id) ?? null);
    };
    const later = () => {
      if (!queued) queued = requestAnimationFrame(lay);
    };
    cancelGesture();
    stopGlide();
    lay();
    const offAny = engine.subscribeAnyWindow(later);
    const offList = engine.subscribeList(later);
    const ro = new ResizeObserver(later);
    ro.observe(stage);
    return () => {
      offAny();
      offList();
      ro.disconnect();
      if (queued) cancelAnimationFrame(queued);
      engine.setScreenLayout(null);
    };
  }, [engine, layout, soloId, stack]);

  // Wheel: pan, or zoom about the pointer with Ctrl/Cmd (and pinch). Not passive, so the page never scrolls.
  useEffect(() => {
    const stage = stageRef.current!;
    const onWheel = (e: WheelEvent) => {
      const t = e.target as HTMLElement;
      // Over an active window's content, the content scrolls (an unfocused one sits under its inert layer).
      const content = t.closest?.('[data-window-content]');
      if (content && content.closest('[data-active]') && !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      // Under a screen layout (Grid) the camera is held: the wheel moves nothing.
      if (engine.hasScreenLayout()) return;
      stopGlide();
      const r = stage.getBoundingClientRect();
      const p = { x: e.clientX - r.left, y: e.clientY - r.top };
      // Line and page deltas (a mouse wheel on some systems) become px.
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
      if (e.ctrlKey || e.metaKey) engine.camera.wheelZoom(p, e.deltaY * k);
      else engine.camera.panBy(-e.deltaX * k, -e.deltaY * k);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [engine]);

  // Space held: the next drag pans, wherever it starts.
  const spaceHeld = useRef(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !(e.target as HTMLElement).closest?.('input, textarea, [contenteditable="true"], [data-window-content]')) spaceHeld.current = true;
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceHeld.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  const onPointerDown = useCallback(
    (e: RPointerEvent<HTMLDivElement>) => {
      const stage = stageRef.current!;
      const target = e.target as HTMLElement;
      // React bubbles events from portals (menus, dialogs, sheets) through the stage: only its own DOM pans (B4).
      if (!fromStageDom(stage, e.nativeEvent)) return;
      const onWindow = !!target.closest('[data-window], [data-canvas-chrome], .cv-group-label');
      // Under a screen layout (Grid) there is no pan or marquee; a click on the background clears the selection.
      if (engine.hasScreenLayout()) {
        if (layout !== 'focus' && e.button === 0 && !onWindow) engine.clearSelection();
        return;
      }
      const middle = e.button === 1;
      const pan = middle || (e.button === 0 && (spaceHeld.current || (!onWindow && !e.shiftKey)));
      const marquee = e.button === 0 && !onWindow && e.shiftKey && !spaceHeld.current;
      if (!pan && !marquee) return;
      if (gestureActive()) return;
      e.preventDefault();
      stopGlide();
      stage.focus({ preventScroll: true });
      const r = stage.getBoundingClientRect();
      const start: Point = { x: e.clientX - r.left, y: e.clientY - r.top };
      let last = { x: e.clientX, y: e.clientY };
      let moved = false;
      const pointerId = e.pointerId;
      try {
        stage.setPointerCapture(pointerId);
      } catch {
        // synthetic pointer
      }
      engine.setInteracting(true);
      const before = new Set(engine.getUi().selection);
      const move = (m: PointerEvent) => {
        if (m.pointerId !== pointerId) return;
        if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 3) return;
        moved = true;
        if (pan) {
          engine.camera.panBy(m.clientX - last.x, m.clientY - last.y);
          last = { x: m.clientX, y: m.clientY };
        } else {
          const cur = { x: m.clientX - r.left, y: m.clientY - r.top };
          const box = boxOf(start, cur);
          paintMarquee(marqueeRef.current!, box);
          const a = engine.camera.toWorld({ x: box.x, y: box.y });
          const hits = marqueeHits({ x: a.x, y: a.y, w: box.w / engine.camera.get().zoom, h: box.h / engine.camera.get().zoom }, engine.windows());
          engine.select(marqueeSelection(before, hits, true));
        }
      };
      const up = (u: PointerEvent) => {
        if (u.pointerId !== pointerId) return;
        stage.removeEventListener('pointermove', move);
        stage.removeEventListener('pointerup', up);
        stage.removeEventListener('pointercancel', up);
        try {
          stage.releasePointerCapture(pointerId);
        } catch {
          // released
        }
        engine.setInteracting(false);
        paintMarquee(marqueeRef.current!, null);
        // A click (no drag) on the background clears the selection.
        if (!moved && !onWindow && !middle) engine.clearSelection();
        engine.scheduleLod();
        if (marquee && moved) {
          const n = engine.getUi().selection.size;
          engine.announce(`${n} window${n === 1 ? '' : 's'} selected`);
        }
      };
      stage.addEventListener('pointermove', move);
      stage.addEventListener('pointerup', up);
      stage.addEventListener('pointercancel', up);
    },
    [engine, layout],
  );

  const onKeyDown = useCallback(
    (e: RKeyboardEvent<HTMLDivElement>) => {
      // Keys typed in a portal (a window's menu, the rename confirm, the shortcut sheet) aren't canvas keys.
      if (!stageRef.current || !fromStageDom(e.currentTarget, e.nativeEvent)) return;
      if (e.key === 'Escape' && back && !(e.target as HTMLElement).closest('[data-window-content], input, textarea')) {
        stageRef.current.focus({ preventScroll: true });
        back();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const onFocus = stack ? (ids: string[]) => focusView(ids[0]) : intents?.onFocusView;
      if (handleKey(engine, e.nativeEvent, { ...intents, onFocusView: onFocus, onShortcuts: () => setSheet(true) })) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    [engine, intents, stack, back, focusView],
  );

  const toScreen = useCallback((p: Point) => engine.camera.toScreen(p), [engine]);
  const toWorld = useCallback((p: Point) => engine.camera.toWorld(p), [engine]);
  const overlays = registeredOverlays();

  const stage = (
    <div
      ref={stageRef}
      className={`cv-stage${className ? ` ${className}` : ''}`}
      data-canvas-stage=""
      data-background={engine.settings.background}
      data-layout={layout ?? undefined}
      role="region"
      aria-label={label}
      aria-describedby="cv-stage-help"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <p id="cv-stage-help" className="cv-sr">
        Tab moves between windows, Enter enters one, Escape leaves it. Press question mark for every shortcut.
      </p>
      <div ref={worldRef} className="cv-world" data-canvas-world="">
        <GroupLayer engine={engine} paintGuides={paintGuides} />
        {ids.map((id) => (
          <Frame key={id} engine={engine} id={id} paintGuides={paintGuides} onFocusView={focusView} />
        ))}
      </div>
      <div className="cv-overlay" data-canvas-overlay="">
        <svg ref={guidesRef} className="cv-guides" aria-hidden />
        <div ref={marqueeRef} className="cv-marquee" data-canvas-marquee="" hidden />
        {overlays.map((O, i) => (
          <O key={i} toScreen={toScreen} toWorld={toWorld} />
        ))}
      </div>
      <div ref={liveRef} className="cv-sr" aria-live="polite" role="status" data-canvas-live="" />
      <WindowsList engine={engine} className="cv-sr" />
      {dock ? (
        <div className="cv-corner-bl" data-canvas-chrome="">
          <DockStrip engine={engine} />
        </div>
      ) : null}
      {children}
      <ShortcutSheet open={sheet} onOpenChange={setSheet} />
    </div>
  );
  // Give the controls a real row so a terminal title bar is reachable at every camera position.
  const workspace = (
    <div className="cv-workspace">
      {zoomPill && (!layout || back) ? (
        <div className="cv-zoom-row" data-canvas-chrome="" onKeyDown={onKeyDown}>
          <ZoomPill engine={engine} canStack={canStack} onStack={startStack} onBack={back} backToStack={stack === 'focus'} />
        </div>
      ) : null}
      {stage}
    </div>
  );
  // Test builds only (the e2e specs set the flag before the app loads): a Profiler counts the commits that render
  // anything inside the stage, for "0 React commits during a pan or a drag" (C-10, C-13).
  return PROFILE && (globalThis as { __fosCanvasProfile?: boolean }).__fosCanvasProfile ? (
    <Profiler id="canvas-stage" onRender={countCommit}>
      {workspace}
    </Profiler>
  ) : (
    workspace
  );
}

/** Portal roots and the popups they hold, wherever they are mounted (a portal can be mounted inside a window). */
const PORTALED = '[data-base-ui-portal], [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]';

/**
 * Did the event happen in the stage's own DOM? Its composed path must hold the
 * stage, with no portal root or popup between the target and the stage. React
 * bubbles a portal's events through its React parents (a window's menu
 * through the frame and the stage) wherever the portal sits in the DOM, so a
 * press on a menu never pans, marquees or takes canvas keys.
 */
function fromStageDom(stage: Element, e: Event): boolean {
  const path = e.composedPath();
  const at = path.indexOf(stage);
  if (at < 0) return false;
  for (let i = 0; i < at; i++) {
    const n = path[i];
    if (n instanceof Element && n.matches(PORTALED)) return false;
  }
  return true;
}

const PROFILE = import.meta.env.DEV || import.meta.env.VITE_FOS_TEST_HOOKS === '1';
function countCommit() {
  const g = globalThis as { __fosCanvasCommits?: number };
  g.__fosCanvasCommits = (g.__fosCanvasCommits ?? 0) + 1;
}
