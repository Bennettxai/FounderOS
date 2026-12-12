import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Bot,
  Boxes,
  BrainCircuit,
  Building2,
  ChevronDown,
  Cloud,
  Cog,
  Database,
  Folder,
  Layers,
  Minus,
  Plug,
  Plus,
  Server,
  Sparkles,
  Split,
  User,
  type LucideIcon,
} from 'lucide-react';
import { AgentAvatar, type AvatarAgent } from '@/avatars';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { WorldCamera, fitWorld, zoomAbout, type WorldView } from '@/graph/engine/camera';
import type { BlueprintLayout, PlacedGroup } from '@/graph/layout/blueprint';
import type { Rect } from '@/graph/types';
import type { BpEdge } from './api';
import { dotGrid, writeDotGrid } from './dot-grid';
import { pointAlong, relationEdges, structuralEdges, type DrawnEdge, type Pt, type SpinePath } from './edges';
import { KIND_LABEL, STATUSES, factsOf, pathOf, statusLabel, str, thingsIn, type Model, type SpineStep } from './model';
import { TRACE_MS, runTrace, type TraceRun, type TraceStep } from './trace';
import { noteRender } from './render-count';
import { agentsQuery } from '@/modules/agents/api';
import './blueprint.css';

/**
 * The Blueprint canvas (W08-03 to W08-09, W08-13, W08-19), drawn the way
 * GladOS drew it: containers, frames and glass cards are HTML inside one
 * world element the camera transforms (one transform write per frame, no
 * React render), structural edges in an SVG layer below, the focused item's
 * relations and the trace's flare in an SVG layer above, the dot grid in
 * screen space. Above 400 drawn elements the structural edges move to a 2D
 * canvas (2.0's dense rule).
 *
 * Focus blurs (GladOS) with one filter: the whole world is the dim layer,
 * blurred and faded as one element, and the focused item and its relations
 * are copied crisp into a second world on top. So at most two elements ever
 * carry a CSS filter, and while the camera moves the blur drops.
 */
export type CameraApi = {
  fitAll: () => void;
  fitTop: () => void;
  zoom: (factor: number) => void;
  flyTo: (id: string) => void;
  /** Trace the chain: the spine with no path, or the given path (top first) to the selection. */
  trace: (path: string[] | null) => void;
  cancelTrace: () => boolean;
};

/** A tiny store so a hover never re-renders the canvas. */
export function createHoverStore() {
  let id: string | null = null;
  const subs = new Set<() => void>();
  return {
    get: () => id,
    set: (v: string | null) => {
      if (v === id) return;
      id = v;
      for (const s of subs) s();
    },
    subscribe: (fn: () => void) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}
export type HoverStore = ReturnType<typeof createHoverStore>;
export const useHovered = (s: HoverStore) => React.useSyncExternalStore(s.subscribe, s.get, s.get);

export const DENSE_ABOVE = 400;
export const INSPECTOR_W = 352;
/** Screen space the floating chrome keeps: the header and legend above, the ask bar below. */
export const CHROME = { top: 112, bottom: 126 } as const;
const LABELS_FROM = 0.6;

export const KIND_ICON: Record<string, LucideIcon> = {
  core: Building2,
  department: Folder,
  agent: Bot,
  person: User,
  skill: Sparkles,
  connector: Plug,
  model: BrainCircuit,
  computer: Server,
  store: Database,
  daemon: Cog,
  group: Layers,
};
const CONTAINER_ICON: Record<string, LucideIcon> = {
  workspace: Building2,
  machine: Server,
  cloud: Cloud,
};

export type CanvasProps = {
  model: Model;
  layout: BlueprintLayout;
  drawn: ReadonlySet<string>;
  edges: BpEdge[];
  spine: SpineStep[];
  level: 1 | 2 | 3;
  focusId: string | null;
  focus: { nodes: Set<string>; edges: Set<string> } | null;
  search: Set<string> | null;
  problems: ReadonlySet<string>;
  reduced: boolean;
  hover: HoverStore;
  inspectorOpen: boolean;
  onSelect: (id: string | null) => void;
  onToggle: (groupId: string) => void;
  onTracing: (busy: boolean) => void;
  cameraRef: React.MutableRefObject<CameraApi | null>;
};

/**
 * Entrance (W08-19), kept outside React: the first compile of a session
 * staggers in; after that, only cards that weren't drawn before crossfade in.
 */
const entrance = (() => {
  let entered = false;
  let seen: Set<string> | null = null;
  return {
    snapshot: () => ({ entering: !entered, seen: seen ? new Set(seen) : null }),
    mark: (ids: string[]) => {
      entered = true;
      seen = new Set([...(seen ?? []), ...ids]);
    },
  };
})();
export const ENTER_STEP_MS = 12;
export const ENTER_CAP_MS = 600;

/** Pointer targets that pan: the ground, frame and container bodies (GladOS: only cards, heads and chrome don't). */
const isBackground = (t: EventTarget | null) =>
  !(t as Element | null)?.closest?.(
    '[data-node], [data-clone-node], [data-clone-of], [data-group][data-open="false"], [data-frame-head], [data-container-head], [data-chrome], button, a, input',
  );

export default function BlueprintCanvas(props: CanvasProps) {
  noteRender('canvas');
  const { model, layout, drawn, edges, spine, level, focusId, focus, search, problems, reduced, hover, inspectorOpen, onSelect, onToggle, onTracing, cameraRef } = props;
  const rootRef = React.useRef<HTMLDivElement>(null);
  const worldRef = React.useRef<HTMLDivElement>(null);
  const litRef = React.useRef<HTMLDivElement>(null);
  const clonesRef = React.useRef<HTMLDivElement>(null);
  const flareRef = React.useRef<SVGGElement>(null);
  const denseRef = React.useRef<HTMLCanvasElement>(null);
  const spotRef = React.useRef<HTMLDivElement>(null);
  const pctRef = React.useRef<HTMLSpanElement>(null);
  /** The dot grid's own element: its variables change every frame, so they sit where nothing inherits them. */
  const gridRef = React.useRef<HTMLDivElement>(null);
  const camRef = React.useRef<WorldCamera | null>(null);
  const gridKey = React.useRef({ key: '' });
  /** While the camera moves, cards passing under the pointer are not hovers (no hover card, no render). */
  const movingRef = React.useRef(false);
  const hoverRef = React.useRef(hover);
  const labelsOn = React.useRef<boolean | null>(null);
  const traceRef = React.useRef<TraceRun | null>(null);
  const [tracePath, setTracePath] = React.useState<Pt[] | null>(null);
  const layoutRef = React.useRef(layout);
  const inspectorRef = React.useRef(inspectorOpen && !!focusId);
  const reducedRef = React.useRef(reduced);
  React.useLayoutEffect(() => {
    layoutRef.current = layout;
    inspectorRef.current = inspectorOpen && !!focusId;
    reducedRef.current = reduced;
  });

  // ---- edges ----
  const roughCount = drawn.size + edges.length + layout.groups.size + layout.containers.size;
  const edgeSet = React.useMemo(
    () =>
      structuralEdges(model, layout, edges, spine, {
        fast: roughCount > DENSE_ABOVE,
        aggregate: level < 3,
      }),
    [model, layout, edges, spine, roughCount, level],
  );
  const elements = drawn.size + edgeSet.edges.length + layout.groups.size + layout.containers.size;
  const dense = elements > DENSE_ABOVE;
  const denseState = React.useRef({
    edges: [] as (DrawnEdge & { lit: boolean; dim: boolean })[],
    colours: {} as Record<string, string>,
  });

  // ---- entrance ----
  const snap = React.useMemo(() => entrance.snapshot(), [layout]); // eslint-disable-line react-hooks/exhaustive-deps
  const entering = snap.entering && !reduced;
  const seen = snap.seen;
  React.useEffect(() => entrance.mark([...layout.nodes.keys(), ...layout.glyphs.keys(), ...layout.groups.keys()]), [layout]);

  // ---- the camera ----
  const area = React.useCallback((): Rect => {
    const r = rootRef.current;
    const w = r?.clientWidth || 1200;
    const h = r?.clientHeight || 800;
    const right = inspectorRef.current ? INSPECTOR_W : 0;
    return {
      x: 0,
      y: CHROME.top,
      w: Math.max(200, w - right),
      h: Math.max(160, h - CHROME.top - CHROME.bottom),
    };
  }, []);

  /** The view the dense layer was last painted at, and when. */
  const densePainted = React.useRef<{ v: WorldView; at: number } | null>(null);
  const paintDense = React.useCallback((v: WorldView) => {
    const c = denseRef.current;
    const root = rootRef.current;
    if (!c || !root) return;
    densePainted.current = { v: { ...v }, at: performance.now() };
    c.style.transform = '';
    const w = root.clientWidth;
    const h = root.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * v.x, dpr * v.y);
    const cols = denseState.current.colours;
    for (const e of denseState.current.edges) {
      g.globalAlpha = e.dim ? 0.08 : e.lit ? 0.95 : 0.32;
      g.strokeStyle = (e.lit && cols[e.kind]) || cols.edge || 'currentColor';
      g.lineWidth = (e.lit ? 1.8 : 1.1) / v.s;
      g.beginPath();
      e.pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.stroke();
    }
    g.globalAlpha = 1;
  }, []);

  const onFrame = React.useCallback(
    (v: WorldView) => {
      const root = rootRef.current;
      if (!root) return;
      if (gridRef.current) writeDotGrid(gridRef.current, dotGrid(v), gridKey.current);
      if (pctRef.current) {
        const t = `${Math.round(v.s * 100)}%`;
        if (pctRef.current.textContent !== t) pctRef.current.textContent = t;
      }
      const on = v.s >= LABELS_FROM;
      if (on !== labelsOn.current) {
        labelsOn.current = on;
        root.toggleAttribute('data-labels', on);
      }
      // The dense layer: while the camera moves its bitmap follows by transform, repainted at most every 150 ms.
      const c = denseRef.current;
      const p = densePainted.current;
      if (c) {
        if (!movingRef.current || !p || performance.now() - p.at > 150) paintDense(v);
        else {
          const k = v.s / p.v.s;
          c.style.transform = `translate(${(v.x - p.v.x * k).toFixed(2)}px, ${(v.y - p.v.y * k).toFixed(2)}px) scale(${k.toFixed(5)})`;
        }
      }
    },
    [paintDense],
  );

  React.useLayoutEffect(() => {
    const cam = new WorldCamera({
      targets: () => [worldRef.current, litRef.current],
      reduced: () => reducedRef.current,
      minScale: 0.1,
      maxScale: 4,
      onFrame,
      onMove: (moving) => {
        movingRef.current = moving;
        if (moving) hoverRef.current.set(null);
        else if (denseRef.current && camRef.current) paintDense(camRef.current.view);
        rootRef.current?.toggleAttribute('data-moving', moving);
      },
    });
    camRef.current = cam;
    return () => {
      cam.dispose();
      camRef.current = null;
    };
  }, [onFrame, paintDense]);

  const view = {
    fitTop: (): WorldView => {
      // The operator and the workspace, its top under the chrome and its bottom above the ask bar.
      const a = area();
      const t = layoutRef.current.top;
      const s = Math.max(0.1, Math.min(1, (a.w - 48) / Math.max(1, t.w), (a.h - 16) / Math.max(1, t.h)));
      return { s, x: a.x + a.w / 2 - (t.x + t.w / 2) * s, y: a.y + 8 - t.y * s };
    },

    fitAll: (): WorldView => fitWorld(layoutRef.current.bounds, area(), 24, 1),
    // Overview opens on the top (the operator and the workspace, §5); Systems and Everything fit all.
    reset: (): WorldView => (level === 1 ? view.fitTop() : view.fitAll()),
  };
  const viewRef = React.useRef(view);
  React.useLayoutEffect(() => {
    viewRef.current = view;
  });

  const rectOf = React.useCallback((id: string): Rect | null => {
    const l = layoutRef.current;
    return l.anchor.get(id)?.rect ?? l.groups.get(id)?.rect ?? l.containers.get(id)?.rect ?? null;
  }, []);

  const flyTo = React.useCallback(
    (id: string, ms = 260) => {
      const cam = camRef.current;
      const r = rectOf(id);
      if (!cam || !r) return;
      const a = area();
      const s = Math.max(0.25, Math.min(1.1, (a.w - 80) / r.w, (a.h - 80) / r.h));
      void cam.tween(
        {
          s,
          x: a.x + a.w / 2 - (r.x + r.w / 2) * s,
          y: a.y + a.h / 2 - (r.y + r.h / 2) * s,
        },
        ms,
      );
    },
    [area, rectOf],
  );

  // The first view, and a new one when the drawn structure changes (a compile, a level).
  const structure = `${level}:${layout.bounds.x},${layout.bounds.y},${layout.bounds.w},${layout.bounds.h}`;
  // Placed per camera: a camera made again (a remount, React's StrictMode
  // double effects) starts at scale 1 and is placed at once, never tweened
  // in, so the page isn't "moving" (no hover) for the first 740 ms.
  const placed = React.useRef<WorldCamera | null>(null);
  React.useLayoutEffect(() => {
    const cam = camRef.current;
    if (!cam) return;
    if (placed.current !== cam) {
      placed.current = cam;
      cam.set(viewRef.current.reset(), false);
      return;
    }
    void cam.tween(viewRef.current.reset(), reducedRef.current ? 0 : 560);
  }, [structure]);

  // The inspector takes 352 px of the camera's area (W08-15): keep the focused item clear of it.
  React.useEffect(() => {
    const cam = camRef.current;
    const root = rootRef.current;
    if (!cam || !root || !focusId || !inspectorOpen) return;
    const r = rectOf(focusId);
    if (!r) return;
    const v = cam.view;
    const sx = v.x + r.x * v.s;
    const sy = v.y + r.y * v.s;
    const a = area();
    const clear = sx >= a.x + 8 && sx + r.w * v.s <= a.x + a.w - 12 && sy >= a.y && sy + r.h * v.s <= a.y + a.h;
    if (!clear) flyTo(focusId, 380);
  }, [focusId, inspectorOpen, layout, area, flyTo, rectOf]);

  // Resizing keeps the view's centre (no fit), and repaints the dense layer.
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let last = { w: root.clientWidth, h: root.clientHeight };
    const ro = new ResizeObserver(() => {
      const cam = camRef.current;
      const w = root.clientWidth;
      const h = root.clientHeight;
      if (!cam || (w === last.w && h === last.h)) return;
      cam.set({ ...cam.view, x: cam.view.x + (w - last.w) / 2 });
      last = { w, h };
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, []);

  // ---- trace ----
  const lit = React.useRef<Set<string>>(new Set());
  const setLit = React.useCallback((ids: string[] | null) => {
    const root = rootRef.current;
    if (!root) return;
    if (ids === null) {
      for (const el of root.querySelectorAll('[data-lit-trace]')) el.removeAttribute('data-lit-trace');
      lit.current.clear();
      return;
    }
    for (const id of ids) {
      lit.current.add(id);
      for (const el of root.querySelectorAll(`[data-node="${CSS.escape(id)}"], [data-clone-node="${CSS.escape(id)}"], [data-edge-to~="${CSS.escape(id)}"]`))
        el.setAttribute('data-lit-trace', '');
      const via = layoutRef.current.anchor.get(id)?.via;
      if (via && via !== id) for (const el of root.querySelectorAll(`[data-group="${CSS.escape(via)}"]`)) el.setAttribute('data-lit-trace', '');
    }
  }, []);

  const runFlares = React.useCallback((paths: Pt[][], ms: number) => {
    const layer = flareRef.current;
    if (!layer) return;
    const dots = paths.map(() => {
      const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      c.setAttribute('class', 'bp-flare');
      c.setAttribute('r', '9');
      layer.appendChild(c);
      return c;
    });
    rootRef.current?.setAttribute('data-flare', '');
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      paths.forEach((p, i) => {
        const at = pointAlong(p, t);
        dots[i].setAttribute('cx', at.x.toFixed(1));
        dots[i].setAttribute('cy', at.y.toFixed(1));
      });
      if (t < 1 && dots[0]?.isConnected) requestAnimationFrame(step);
      else {
        for (const d of dots) d.remove();
        if (layer.childElementCount === 0) rootRef.current?.removeAttribute('data-flare');
      }
    };
    requestAnimationFrame(step);
  }, []);

  const spineRef = React.useRef({ spine, paths: edgeSet.spine });
  React.useLayoutEffect(() => {
    spineRef.current = { spine, paths: edgeSet.spine };
  });

  const cancelTrace = React.useCallback(() => {
    const t = traceRef.current;
    if (!t) return false;
    t.cancel();
    return true;
  }, []);

  const trace = React.useCallback(
    (path: string[] | null) => {
      cancelTrace();
      const root = rootRef.current;
      const cam = camRef.current;
      if (!root || !cam) return;
      let steps: TraceStep[];
      let flarePaths: Pt[][][];
      if (path && path.length > 1) {
        // Trace to the top (2.0), drawn with the same flare: one step per link of the chain.
        const pts = path
          .map((id) => rectOf(id))
          .filter((r): r is Rect => !!r)
          .map((r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 }));
        setTracePath(pts);
        steps = path.slice(1).map((id, i) => ({ from: path[i], to: [id] }));
        flarePaths = steps.map((_, i) => [[pts[i], pts[i + 1]].filter(Boolean)]);
      } else {
        const { spine: sp, paths } = spineRef.current;
        steps = sp;
        flarePaths = sp.map((_, i) => paths.filter((p: SpinePath) => p.step === i).map((p) => p.pts));
        void cam.tween(viewRef.current.fitAll(), reducedRef.current ? 0 : 260);
      }
      root.setAttribute('data-trace', reducedRef.current ? 'still' : 'running');
      onTracing(true);
      const run = runTrace(
        steps,
        {
          light: (ids, step) => {
            setLit(ids);
            root.setAttribute('data-trace-step', String(step));
          },
          flare: (step, ms) => runFlares(flarePaths[step] ?? [], ms),
          clear: () => {
            setLit(null);
            for (const d of flareRef.current?.querySelectorAll('.bp-flare') ?? []) d.remove();
            root.removeAttribute('data-trace');
            root.removeAttribute('data-trace-step');
            root.removeAttribute('data-flare');
            setTracePath(null);
            traceRef.current = null;
            onTracing(false);
          },
        },
        reducedRef.current,
      );
      traceRef.current = run;
    },
    [cancelTrace, onTracing, rectOf, runFlares, setLit],
  );
  React.useEffect(() => () => void traceRef.current?.cancel(), []);

  React.useEffect(() => {
    cameraRef.current = {
      fitAll: () => void camRef.current?.tween(viewRef.current.fitAll(), 260),
      fitTop: () => void camRef.current?.tween(viewRef.current.fitTop(), 260),
      zoom: (f) => {
        const cam = camRef.current;
        if (!cam) return;
        const a = area();
        void cam.tween(zoomAbout(cam.view, f, a.x + a.w / 2, a.y + a.h / 2, 0.1, 4), 260);
      },
      flyTo: (id) => flyTo(id),
      trace,
      cancelTrace,
    };
  }, [cameraRef, area, flyTo, trace, cancelTrace]);

  // ---- marks: focus, search, problems (imperative: a click never re-renders the layers) ----
  const relations = React.useMemo(
    () => (focusId && focus ? relationEdges(model, layout, focusId, focus.edges, seedsOf(model, focusId), dense) : []),
    [model, layout, focusId, focus, dense],
  );

  const applyMarks = React.useCallback(() => {
    const root = rootRef.current;
    const world = worldRef.current;
    const clones = clonesRef.current;
    if (!root || !world || !clones) return;
    const set = (el: Element, attr: string, on: boolean) => (on ? el.setAttribute(attr, '') : el.removeAttribute(attr));
    const hot = focus?.nodes ?? null;
    // W08-21: focus dims the world as one layer (its `data-bp-dimmed`, the filter and the crisp clones), so
    // `data-dim` is written only where it draws: search without a focus (`data-mode="search"`). A focus
    // change then touches the few related items, not every node, group, container and edge.
    const focused = !!(focusId && focus);
    const dimNode = (id: string) => !focused && !!search && !search.has(id);
    for (const el of world.querySelectorAll('[data-node]')) {
      const id = el.getAttribute('data-node') ?? '';
      set(el, 'data-dim', dimNode(id));
      set(el, 'data-hot', !!hot && hot.has(id) && id !== focusId);
      set(el, 'data-selected', id === focusId);
    }
    for (const el of world.querySelectorAll('[data-group]')) {
      const gid = el.getAttribute('data-group') ?? '';
      const g = model.groups.get(gid);
      const dim = !focused && !!search && el.getAttribute('data-open') === 'false' && !(g ? thingsIn(model, gid) : []).some((t) => search.has(t));
      set(el, 'data-dim', dim);
      set(el, 'data-selected', gid === focusId);
    }
    // Containers dim only through the world's layer (search never dims them), so they carry no data-dim.
    for (const el of world.querySelectorAll('[data-container]')) set(el, 'data-selected', el.getAttribute('data-container') === focusId);
    const painted = edgeSet.edges.map((e) => {
      const isLit = !!focus && e.keys.some((k) => focus.edges.has(k));
      return {
        ...e,
        lit: isLit,
        // the dense canvas fades unrelated edges under a focus too (paintDense); the DOM's data-dim is search only
        dim: (!!focus && !isLit) || (!!search && !e.ends.some((x) => search.has(x))),
      };
    });
    const flags = new Map(painted.map((e) => [e.key, e]));
    for (const el of world.querySelectorAll('[data-edge]')) {
      const fl = flags.get(el.getAttribute('data-edge') ?? '');
      set(el, 'data-lit', !!fl?.lit);
      set(el, 'data-dim', !focused && !!fl?.dim);
    }
    root.setAttribute('data-mode', focusId && focus ? 'focus' : search ? 'search' : 'rest');
    set(world, 'data-bp-dimmed', focused);

    // The crisp copies on top of the dim layer: the focused item and everything related.
    clones.replaceChildren();
    if (focusId && focus) {
      const want = new Map<string, Rect>();
      const l = layoutRef.current;
      for (const id of [focusId, ...focus.nodes]) {
        const a = l.anchor.get(id);
        if (a && !want.has(a.via)) want.set(a.via, a.rect);
        else if (!a && l.groups.has(id) && !want.has(id)) want.set(id, l.groups.get(id)!.open ? l.groups.get(id)!.header : l.groups.get(id)!.rect);
      }
      const frag = document.createDocumentFragment();
      for (const [via, r] of want) {
        const src =
          world.querySelector(`[data-node="${CSS.escape(via)}"]`) ??
          world.querySelector(`[data-group="${CSS.escape(via)}"][data-open="false"]`) ??
          world.querySelector(`[data-group="${CSS.escape(via)}"] > [data-frame-head]`);
        if (!src) continue;
        const copy = src.cloneNode(true) as HTMLElement;
        for (const el of [copy, ...copy.querySelectorAll('[data-node], [data-group], [data-group-toggle]')]) {
          const n = el.getAttribute('data-node');
          if (n !== null) {
            el.removeAttribute('data-node');
            el.setAttribute('data-clone-node', n);
          }
          const g = el.getAttribute('data-group');
          if (g !== null) {
            el.removeAttribute('data-group');
            el.setAttribute('data-clone-group', g);
          }
          el.removeAttribute('data-group-toggle');
          el.removeAttribute('data-testid');
          el.removeAttribute('data-dim');
          el.classList.remove('bp-enter', 'bp-new', 'glass-materialise');
        }
        if (copy.style.transform) copy.style.transform = 'none';
        const wrap = document.createElement('div');
        wrap.className = 'bp-clone';
        wrap.setAttribute('data-clone-of', via);
        wrap.style.transform = `translate(${r.x}px, ${r.y}px)`;
        wrap.style.width = `${r.w}px`;
        wrap.style.height = `${r.h}px`;
        wrap.appendChild(copy);
        frag.appendChild(wrap);
      }
      clones.appendChild(frag);
    }
    denseState.current.edges = painted;
    // While the camera moves the dense bitmap follows by transform and is repainted when it stops (onMove),
    // so a re-mark mid-move (each slice of a level change lands as the camera glides) doesn't repaint it.
    if (dense && camRef.current && !movingRef.current) paintDense(camRef.current.view);
    // A trace's lit marks survive a re-mark.
    if (lit.current.size) setLit([...lit.current]);
  }, [focus, focusId, search, edgeSet, dense, model, layout, paintDense, setLit]); // eslint-disable-line react-hooks/exhaustive-deps -- a new layout means new elements to mark
  React.useLayoutEffect(() => applyMarks(), [applyMarks]);
  // Cards that mount a slice at a time (Progressive) take the current marks as they land.
  const marksRef = React.useRef(applyMarks);
  React.useLayoutEffect(() => {
    marksRef.current = applyMarks;
  });
  const onGrow = React.useCallback(() => marksRef.current(), []);

  // Token colours for the dense layer, read once per ground and accent.
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const read = () => {
      const cs = getComputedStyle(root);
      const cols: Record<string, string> = {
        edge: cs.getPropertyValue('--bp-edge').trim(),
      };
      for (const k of ['pillar', 'member_of', 'reports_to', 'uses_skill', 'uses', 'runs_on', 'reads', 'delivers_to', 'commands'])
        cols[k] = cs.getPropertyValue(`--bp-edge-${k}`).trim();
      denseState.current.colours = cols;
      if (camRef.current && denseRef.current) paintDense(camRef.current.view);
    };
    read();
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-ground', 'data-accent', 'data-theme', 'style'],
    });
    return () => obs.disconnect();
  }, [paintDense, dense]);

  // ---- pointer: pan, wheel, glow spot, hover, click ----
  const drag = React.useRef<{
    x: number;
    y: number;
    moved: boolean;
    id: number;
  } | null>(null);
  React.useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-chrome]')) return;
      const cam = camRef.current;
      if (!cam) return;
      e.preventDefault();
      const b = root.getBoundingClientRect();
      // Pinch (ctrl+wheel in Chrome) or ctrl+wheel zooms about the cursor; two-finger scroll pans.
      if (e.ctrlKey || e.metaKey) cam.zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - b.left, e.clientY - b.top);
      else cam.panBy(-e.deltaX, -e.deltaY);
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, []);

  const idAt = (t: EventTarget | null): string | null => {
    const el = (t as Element | null)?.closest?.('[data-node], [data-clone-node]');
    return el ? (el.getAttribute('data-node') ?? el.getAttribute('data-clone-node')) : null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !isBackground(e.target)) return;
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      moved: false,
      id: e.pointerId,
    };
    rootRef.current?.setAttribute('data-panning', '');
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root) return;
    if (spotRef.current) {
      const b = root.getBoundingClientRect();
      spotRef.current.style.transform = `translate(${(e.clientX - b.left).toFixed(0)}px, ${(e.clientY - b.top).toFixed(0)}px)`;
    }
    const d = drag.current;
    const cam = camRef.current;
    if (!d || !cam) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) <= 3) return;
    if (!d.moved) {
      d.moved = true;
      hover.set(null);
      try {
        root.setPointerCapture(d.id);
      } catch {
        // a synthetic pointer has nothing to capture
      }
    }
    d.x = e.clientX;
    d.y = e.clientY;
    cam.panBy(dx, dy);
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    rootRef.current?.removeAttribute('data-panning');
    if (d && !d.moved && isBackground(e.target) && e.type === 'pointerup') onSelect(null);
  };
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const t = e.target as Element;
    const toggle = t.closest?.('[data-group-toggle]');
    if (toggle) {
      e.stopPropagation();
      const gid = toggle.getAttribute('data-group-toggle')!;
      onToggle(gid);
      onSelect(gid);
      return;
    }
    const id = idAt(t);
    if (id) {
      e.stopPropagation();
      onSelect(id);
      return;
    }
    const g = t.closest?.('[data-frame-head], [data-group][data-open="false"], [data-clone-group]');
    if (g) {
      e.stopPropagation();
      const holder = g.hasAttribute('data-frame-head') ? g.parentElement : g;
      onSelect(holder?.getAttribute('data-group') ?? g.getAttribute('data-clone-group'));
      return;
    }
    const c = t.closest?.('[data-container-head]');
    if (c) onSelect(c.getAttribute('data-container-head'));
  };
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const id = idAt(e.target);
    if (id) flyTo(id);
    else if (isBackground(e.target)) void camRef.current?.tween(viewRef.current.reset(), 260);
  };
  // A drag sweeping over cards is a pan, not a hover: no hover card, no render, while the camera is held.
  const onOver = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current || movingRef.current) return;
    hover.set(idAt(e.target));
  };
  const onOut = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current || movingRef.current) return;
    const next = idAt(e.relatedTarget);
    if (next !== hover.get()) hover.set(next);
  };

  return (
    <div
      ref={rootRef}
      className="bp-canvas"
      data-testid="bp-canvas"
      data-layout="blueprint.stage"
      data-dense={dense ? '' : undefined}
      data-elements={elements}
      data-level={level}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerOver={onOver}
      onPointerOut={onOut}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <div ref={gridRef} className="bp-grid" data-testid="bp-grid" aria-hidden />
      {reduced ? null : <div ref={spotRef} className="bp-spot" data-testid="bp-spot" aria-hidden />}
      {dense ? <canvas ref={denseRef} className="bp-dense" data-testid="bp-dense" aria-hidden /> : null}
      <div
        ref={worldRef}
        className="bp-world"
        data-layer="world"
        data-testid="bp-svg"
        role="img"
        aria-label="The Blueprint: the operator, the workspace, then each machine and the cloud"
      >
        <World model={model} layout={layout} edges={dense ? null : edgeSet.edges} labels={edgeSet.labels} problems={problems} entering={entering} seen={seen} onGrow={onGrow} />
      </div>
      <div ref={litRef} className="bp-world bp-lit" data-layer="lit" aria-hidden>
        <div ref={clonesRef} className="bp-layer" data-layer="clones" />
        <svg className="bp-edges bp-edges-top" data-layer="relations">
          {relations.map((e) => (
            <g key={e.key} className="bp-edge" data-edge={e.key} data-kind={e.kind} data-lit="" style={{ '--bp-tint': `var(--bp-k-${e.tint})` } as React.CSSProperties}>
              <path className="line" d={e.d} />
              <circle className="port" cx={e.pts[0].x} cy={e.pts[0].y} r={3.5} />
              <circle className="port" cx={e.pts[e.pts.length - 1].x} cy={e.pts[e.pts.length - 1].y} r={3.5} />
            </g>
          ))}
          {tracePath && tracePath.length > 1 ? (
            <polyline className="bp-trace" data-testid="bp-trace" points={tracePath.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')} />
          ) : null}
          <g ref={flareRef} data-layer="flare" />
        </svg>
      </div>
      <div className="bp-zoom" data-chrome="" data-layout="blueprint.zoom">
        <ButtonGroup orientation="vertical" aria-label="Zoom">
          <ZoomButton label="Zoom in" hint="+" testId="bp-zoom-in" onClick={() => cameraRef.current?.zoom(1.25)}>
            <Plus aria-hidden />
          </ZoomButton>
          <ZoomButton label="Zoom out" hint="-" testId="bp-zoom-out" onClick={() => cameraRef.current?.zoom(0.8)}>
            <Minus aria-hidden />
          </ZoomButton>
        </ButtonGroup>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                className="bp-pct"
                aria-label="Zoom level: fit the top"
                aria-keyshortcuts="t"
                data-testid="bp-zoom-pct"
                onClick={() => cameraRef.current?.fitTop()}
              />
            }
          >
            {/* Written by the camera's frame callback; React never fills this span, so it never fights it. */}
            <span ref={pctRef} className="tabular-nums" data-testid="bp-zoom-readout" />
          </TooltipTrigger>
          <TooltipContent>Fit the top (t)</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

function ZoomButton({ label, hint, testId, onClick, children }: { label: string; hint: string; testId: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button size="icon-sm" variant="outline" aria-label={label} aria-keyshortcuts={hint} data-testid={testId} onClick={onClick} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent side="right">
        {label} ({hint})
      </TooltipContent>
    </Tooltip>
  );
}

/** The ids a focus starts from: the item, or a group's or container's things. */
function seedsOf(m: Model, id: string): Set<string> {
  if (m.nodes.has(id)) return new Set([id]);
  if (m.groups.has(id)) return new Set(thingsIn(m, id));
  const c = m.containers.get(id);
  if (c) return new Set([...(c.node_id ? [c.node_id] : []), ...c.members.flatMap((g) => thingsIn(m, g))]);
  return new Set();
}

type WorldProps = {
  model: Model;
  layout: BlueprintLayout;
  edges: DrawnEdge[] | null;
  labels: { key: string; text: string; at: Pt; kind: string }[];
  problems: ReadonlySet<string>;
  entering: boolean;
  seen: Set<string> | null;
  onGrow: () => void;
};

const pos = (r: Rect): React.CSSProperties => ({
  transform: `translate(${r.x}px, ${r.y}px)`,
  width: r.w,
  height: r.h,
});

/** Up to 4 status pips: the statuses present, in order. */
function Pips({ statuses }: { statuses: string[] }) {
  const present = STATUSES.filter((s) => statuses.includes(s)).slice(0, 4);
  return (
    <span className="bp-pips" aria-hidden>
      {present.map((s) => (
        <i key={s} data-status={s} />
      ))}
    </span>
  );
}

/** The drawn world; memoised so focus, search, hover and the camera never re-render it. */
/** A Blueprint agent node (`agent:<uuid>`) as W05's avatar agent: the chosen avatar when the agents query has it, else the default (built-ins by key). */
export function bpAgent(nodeId: string, label: string, data: Record<string, unknown> | undefined, known: ReadonlyMap<string, { name: string; avatar?: AvatarAgent['avatar'] }>): AvatarAgent {
  const id = nodeId.replace(/^agent:/, '');
  const k = known.get(id);
  return { id, name: k?.name ?? label, avatar: k?.avatar ?? null, builtin_key: str(data, 'builtin_key') || null };
}

const World = React.memo(function World({ model, layout, edges, labels, problems, entering, seen, onGrow }: WorldProps) {
  noteRender('world');
  // Agent nodes draw their W05 avatar, joined by id to the agents query (one render when it lands).
  const agents = useQuery(agentsQuery);
  const byAgent = React.useMemo(() => new Map((agents.data ?? []).map((a) => [a.id, a])), [agents.data]);
  // The stagger's order: collapsed group cards, then things, then the spine's glyphs (stable across progressive renders).
  const order = new Map<string, number>();
  for (const g of layout.groups.values()) if (!g.open) order.set(g.id, order.size);
  for (const id of layout.nodes.keys()) order.set(id, order.size);
  for (const id of layout.glyphs.keys()) order.set(id, order.size);
  const motion = (id: string, card: boolean): { className: string; style?: React.CSSProperties } => {
    if (entering)
      return card
        ? {
            className: 'bp-enter',
            style: {
              '--d': `${Math.min((order.get(id) ?? 0) * ENTER_STEP_MS, ENTER_CAP_MS)}ms`,
            } as React.CSSProperties,
          }
        : { className: 'glass-materialise' };
    if (seen && !seen.has(id)) return { className: 'bp-new' };
    return { className: '' };
  };

  const statusesIn = (gid: string) => thingsIn(model, gid).map((t) => model.nodes.get(t)?.status ?? '');

  const containers = [...layout.containers.values()].map((pc) => {
    const c = model.containers.get(pc.id);
    if (!c) return null;
    const Icon = CONTAINER_ICON[c.kind] ?? Boxes;
    const head = c.node_id && !layout.glyphs.has(c.node_id) && layout.heads.has(c.node_id) ? model.nodes.get(c.node_id) : undefined;
    const things = c.members.flatMap((g) => thingsIn(model, g));
    const n = (k: string) => things.filter((t) => model.nodes.get(t)?.kind === k).length;
    const chips = (
      (c.kind === 'workspace'
        ? [
            ['agents', n('agent')],
            ['departments', n('department')],
            ['skills', n('skill')],
          ]
        : c.kind === 'cloud'
          ? [
              ['connectors', n('connector')],
              ['models', n('model')],
            ]
          : [
              ['stores', n('store')],
              ['daemons', n('daemon')],
            ]) as [string, number][]
    ).filter(([, v]) => v > 0);
    const what =
      c.kind === 'workspace'
        ? 'The workspace: departments, agents, skills and people'
        : c.kind === 'cloud'
          ? 'Services this workspace reaches over the network'
          : head?.data?.install === true
            ? 'The machine FounderOS runs on'
            : 'A computer agents run on';
    const m = motion(pc.id, false);
    return (
      <div key={pc.id} className={`bp-container ${m.className}`} data-container={pc.id} data-kind={c.kind} style={pos(pc.rect)}>
        <div className="bp-ch" data-container-head={pc.id} data-node={head?.id} data-kind={head?.kind} data-status={head?.status}>
          <span className="bp-ci">
            <Icon aria-hidden />
          </span>
          <span className="bp-ct-wrap">
            <span className="bp-ct">{c.label}</span>
            <span className="bp-cs">{head ? `${what} · ${statusLabel('computer', head.status)}` : what}</span>
          </span>
        </div>
        {chips.length ? (
          <div className="bp-cf">
            {chips.map(([k, v]) => (
              <span key={k}>
                {k} {v}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  });

  const groups = [...layout.groups.values()]
    .sort((a, b) => a.depth - b.depth)
    .map((pg) => <GroupBox key={pg.id} pg={pg} model={model} statuses={statusesIn(pg.id)} problems={problems} motion={motion(pg.id, !pg.open)} />);

  const card = (id: string, r: Rect & { shape: string }) => {
    const n = model.nodes.get(id);
    if (!n) return null;
    const Icon = r.shape === 'diamond' ? Split : (KIND_ICON[n.kind] ?? Boxes);
    const m = motion(id, true);
    const sub = str(n.data, 'sub');
    const style = { ...pos(r), ...(m.style ?? {}) };
    const common = {
      className: `bp-node ${m.className}`,
      'data-node': id,
      'data-kind': n.kind,
      'data-status': n.status,
      'data-shape': r.shape,
      'data-problem': problems.has(id) ? '' : undefined,
      style,
    };
    if (r.shape === 'diamond' || r.shape === 'operator') {
      const caption =
        r.shape === 'diamond' ? `${sub || 'Routes every request'} · ${statusLabel(n.kind, n.status)}` : `Operator · ${str(n.data, 'sub') || 'Owner'} · everything answers to here`;
      return (
        <div key={id} {...common} title={`${n.label}, ${KIND_LABEL[n.kind] ?? n.kind}, ${statusLabel(n.kind, n.status)}`}>
          <div className="bp-card">
            <Icon aria-hidden />
          </div>
          <div className="bp-label">
            <span className="t">{n.label}</span>
            <span className="s">{caption}</span>
          </div>
        </div>
      );
    }
    const facts = factsOf(n);
    const line =
      r.shape === 'hero'
        ? `Workspace · ${model.counts.department ?? 0} departments · ${model.counts.agent ?? 0} agents · ${model.counts.skill ?? 0} skills`
        : `${statusLabel(n.kind, n.status)} · ${sub || KIND_LABEL[n.kind] || n.kind}`;
    return (
      <div key={id} {...common} title={`${n.label}, ${KIND_LABEL[n.kind] ?? n.kind}, ${statusLabel(n.kind, n.status)}`}>
        <div className="bp-card">
          {n.kind === 'agent' ? (
            <span className="bp-tile bp-avatar">
              <AgentAvatar agent={bpAgent(id, n.label, n.data, byAgent)} size={r.shape === 'hero' ? 'md' : 'xs'} decorative />
            </span>
          ) : (
            <span className="bp-tile">
              <Icon aria-hidden />
            </span>
          )}
          <span className="bp-ttl">
            <span className="t">{n.label}</span>
            <span className="s">{line}</span>
          </span>
          {r.shape === 'hero' ? null : <Pips statuses={[n.status]} />}
          {r.shape === 'hero' && facts.slug ? <span className="bp-count">{facts.slug}</span> : null}
        </div>
      </div>
    );
  };

  return (
    <>
      <svg className="bp-edges" data-layer="edges" aria-hidden>
        {(edges ?? []).map((e) => (
          <g
            key={e.key}
            className="bp-edge"
            data-edge={e.key}
            data-kind={e.kind}
            data-spine={e.spine !== undefined ? String(e.spine) : undefined}
            data-edge-to={e.spine !== undefined ? e.ends.slice(1).join(' ') : undefined}
          >
            <path className="line" d={e.d} />
            {e.bare ? null : (
              <>
                <circle className="port" cx={e.pts[0].x} cy={e.pts[0].y} r={3} />
                <circle className="port" cx={e.pts[e.pts.length - 1].x} cy={e.pts[e.pts.length - 1].y} r={3} />
              </>
            )}
          </g>
        ))}
      </svg>
      <div className="bp-layer" data-layer="containers">
        {containers}
      </div>
      <div className="bp-layer" data-layer="groups">
        {groups}
      </div>
      <div className="bp-layer" data-layer="nodes">
        <Progressive items={layout.nodes} render={card} onGrow={onGrow} />
      </div>
      <div className="bp-layer" data-layer="spine">
        {[...layout.glyphs.entries()].map(([id, r]) => card(id, r))}
      </div>
      <div className="bp-layer bp-labels" data-layer="labels" aria-hidden>
        {labels.map((l) => (
          <span
            key={l.key}
            className="bp-pill"
            data-label={l.key}
            data-kind={l.kind}
            style={{
              transform: `translate(${l.at.x}px, ${l.at.y}px) translate(-50%, -50%)`,
            }}
          >
            {l.text}
          </span>
        ))}
      </div>
    </>
  );
});

/**
 * Mounts a long list of cards a slice per frame (W08 §6: a level 1 to 3
 * change runs no long task). A short list mounts at once; a long one shows
 * its first 24 cards in the first frame and 24 more each frame after.
 * W08-21: a card is about 31 elements, so a slice of 60 (about 1,900 new
 * elements to style, lay out and paint) took two vsyncs at 60 Hz on several
 * frames of the change (p95 33.3 ms in 5 of 6 runs); 24 keeps each frame
 * inside one (16.7 ms in 6 of 6), and 289 cards are in within 12 frames.
 * A new long list (a level change) mounts no card in the commit that brings
 * it: that commit restyles every group frame that opens and every container
 * (about 2,200 elements at level 1 to 3), and with the first 24 cards as well
 * it was one 17 to 21 ms task; without them 5 to 9 ms, and the cards follow
 * a frame later.
 */
const SLICE = 24;
function Progressive<R>({ items, render, onGrow }: { items: Map<string, R>; render: (id: string, r: R) => React.ReactNode; onGrow: () => void }) {
  const all = React.useMemo(() => [...items.entries()], [items]);
  const [shown, setShown] = React.useState({ items, n: all.length <= SLICE * 2 ? all.length : SLICE });
  // A new list starts over (state keyed to the list, not an effect), and a long one starts empty: the
  // commit that brings it (a level change) already restyles every group frame that opens.
  const n = shown.items === items ? shown.n : all.length <= SLICE * 2 ? all.length : 0;
  if (shown.items !== items) setShown({ items, n });
  const first = React.useRef(true);
  React.useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    onGrow();
  }, [n, onGrow]);
  React.useEffect(() => {
    if (n >= all.length) return;
    const raf = requestAnimationFrame(() => setShown((s) => (s.items === items ? { items, n: Math.min(all.length, s.n + SLICE) } : s)));
    return () => cancelAnimationFrame(raf);
  }, [n, all.length, items]);
  return <>{all.slice(0, n).map(([id, r]) => cardOnce(render, id, r))}</>;
}

/**
 * W08-21: each slice re-renders Progressive's list; a card already in keeps its element object, so React
 * skips it instead of diffing every mounted card (about 31 elements each) again on every frame. Keyed by
 * the render function, which is new whenever World renders again (new data, a new layout), so a stale
 * card is never reused; made lazily, so a slice makes only its own cards.
 */
const made = new WeakMap<object, Map<string, React.ReactNode>>();
function cardOnce<R>(render: (id: string, r: R) => React.ReactNode, id: string, r: R): React.ReactNode {
  let m = made.get(render);
  if (!m) made.set(render, (m = new Map()));
  let el = m.get(id);
  if (el === undefined) m.set(id, (el = render(id, r)));
  return el;
}

function GroupBox({
  pg,
  model,
  statuses,
  problems,
  motion,
}: {
  pg: PlacedGroup;
  model: Model;
  statuses: string[];
  problems: ReadonlySet<string>;
  motion: { className: string; style?: React.CSSProperties };
}) {
  const g = model.groups.get(pg.id);
  if (!g) return null;
  const head = g.node_id ? model.nodes.get(g.node_id) : undefined;
  const kind = head?.kind ?? g.kind_filter[0] ?? 'group';
  const Icon = KIND_ICON[head ? head.kind : 'group'] ?? Layers;
  const label = head?.label ?? g.label;
  const sub = head ? str(head.data, 'sub') || 'Department' : `${pg.count} ${pg.count === 1 ? 'thing' : 'things'}`;
  const tint = { '--c': `var(--bp-k-${kind})` } as React.CSSProperties;
  const headAttrs = head
    ? {
        'data-node': head.id,
        'data-kind': head.kind,
        'data-status': head.status,
        'data-problem': problems.has(head.id) ? '' : undefined,
      }
    : {};
  // A collapsed group with no head toggles from anywhere on it, so its chevron is only a mark.
  const toggle =
    !pg.open && !head ? (
      <span className="bp-chev" aria-hidden>
        <ChevronDown aria-hidden />
      </span>
    ) : (
      <span className="bp-chev" role="button" aria-label={`${pg.open ? 'Close' : 'Open'} ${label}`} data-group-toggle={pg.id}>
        <ChevronDown aria-hidden />
      </span>
    );
  if (!pg.open) {
    return (
      <div
        className={`bp-gcard ${motion.className}`}
        data-group={pg.id}
        data-open="false"
        data-group-toggle={head ? undefined : pg.id}
        data-kind={kind}
        style={{ ...pos(pg.rect), ...tint, ...(motion.style ?? {}) }}
        {...(head
          ? {
              'data-node': head.id,
              'data-status': head.status,
              'data-problem': problems.has(head.id) ? '' : undefined,
            }
          : {})}
      >
        <div className="bp-card">
          <span className="bp-tile">
            <Icon aria-hidden />
          </span>
          <span className="bp-ttl">
            <span className="t">{label}</span>
            <span className="s">{head ? sub : g.unavailable ? 'Source unavailable' : `${KIND_LABEL[g.kind_filter[0] ?? ''] ?? 'Group'} group`}</span>
          </span>
          <Pips statuses={statuses} />
          <span className="bp-count">{pg.count}</span>
          {toggle}
        </div>
      </div>
    );
  }
  return (
    <div className={`bp-frame ${motion.className}`} data-group={pg.id} data-open="true" data-kind={kind} data-depth={pg.depth} style={{ ...pos(pg.rect), ...tint }}>
      <div className="bp-fh" data-frame-head="" {...headAttrs}>
        <span className="bp-fi">
          <Icon aria-hidden />
        </span>
        <span className="bp-ft">{label}</span>
        <span className="bp-fs">{head ? sub : ''}</span>
        <span className="bp-fc">
          <Pips statuses={statuses} />
          <span className="n">{pg.count}</span>
          {toggle}
        </span>
      </div>
      {g.unavailable && pg.note ? (
        <div
          className="bp-note"
          data-unavailable={pg.id}
          style={{
            transform: `translate(${pg.note.x - pg.rect.x}px, ${pg.note.y - pg.rect.y}px)`,
            width: pg.note.w,
          }}
        >
          Source unavailable: {g.unavailable}
        </div>
      ) : null}
    </div>
  );
}

export { pathOf };
export const TRACE_TIMING = TRACE_MS;
