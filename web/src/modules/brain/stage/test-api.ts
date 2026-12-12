/**
 * The Brain page's test hooks (W06-09's rule): `window.__kgBrain`, built in
 * only with VITE_FOS_TEST_HOOKS=1. Every line sits inside `if (HOOKS)`, so a
 * production build drops it (tests/unit/test-hooks-stripped.test.ts).
 */
import type { BrainStage } from '@/graph/scene/brain-stage';
import { HOOKS } from '@/graph/scene/hooks';
import { KIND_NAMES, type KindCode } from '@/graph/scene/model';
import type { StageOverlay } from './overlay';
import type { PulseQueue } from './pulses';

export type BrainTestApi = {
  ready: boolean;
  /** Page-clock ms: the payload arrived, the first frame after it, the entrance settled. */
  timings: { received: number; firstFrame: number; settled: number };
  mode(): string;
  focused(): number;
  seats(): number;
  focus(i: number): void;
  step(dir: 1 | -1): void;
  home(): void;
  openCore(): void;
  hover(id: string | null): void;
  /** Client coordinates of a node's target position and its hit radius. */
  nodeAt(id: string): { x: number; y: number; r: number } | null;
  /** Ids of nodes visible in the current pose, optionally of one kind. */
  ids(kind?: string): string[];
  setTime(ms: number | null): void;
  loseContext(): boolean;
  renderer(): string;
  stageRect(): { x: number; y: number; w: number; h: number };
  labels(): number;
  cursor(): string | null;
  pulses(): { active: number; waiting: number; collapsed: number; maxRunning: number; sparksNow: number };
  /** A node's current scale and alpha (the CPU mirror), for the motion marks. */
  pose(id: string): { x: number; y: number; s: number; a: number } | null;
  /** A node's hover state now: the alpha factor (0.25 when dimmed) and the lift (1.35 when hovered). */
  hoverOf(id: string): { alpha: number; lift: number } | null;
  /** The dive's layout is loaded (opening the core is instant). */
  coreLoaded(): boolean;
  /** Every department's focus extras (W06-19) are loaded and in the scene. */
  extrasLoaded(): boolean;
  /** The engine's palette: each entry's token and its resolved straight RGBA (0..1). */
  palette(): { token: string; rgba: number[] }[];
};

declare global {
  interface Window {
    __kgBrain?: BrainTestApi;
  }
}

/** Install the API; returns the per-frame hook and the uninstall. Null in a production build. */
export function installBrainHooks(stage: BrainStage, overlay: StageOverlay, queue: PulseQueue): { onFrame: () => void; uninstall: () => void } | null {
  if (HOOKS) {
    const host = stage.engine.host;
    const timings = { received: 0, firstFrame: 0, settled: 0 };
    const t = new Float32Array(4);
    let watching = false;
    const api: BrainTestApi = {
      ready: false,
      timings,
      mode: () => stage.mode,
      focused: () => stage.focused,
      seats: () => stage.scene?.rest.seats.length ?? 0,
      focus: (i) => stage.focus(i),
      step: (d) => stage.step(d),
      home: () => stage.home(),
      openCore: () => stage.openCore(),
      hover: (id) => {
        const m = stage.engine.model;
        stage.engine.hover(id === null || !m ? -1 : (m.index.get(id) ?? -1));
      },
      nodeAt: (id) => {
        const m = stage.engine.model;
        const i = m?.index.get(id);
        if (!m || i === undefined) return null;
        m.target(i, t);
        const rect = host.getBoundingClientRect();
        return { x: rect.left + stage.engine.cssW / 2 + t[0], y: rect.top + stage.engine.cssH / 2 + t[1], r: m.hitR[i] * t[2] };
      },
      ids: (kind) => {
        const m = stage.engine.model;
        if (!m) return [];
        const out: string[] = [];
        for (let i = 0; i < m.n; i++) {
          if (kind && KIND_NAMES[m.kind[i] as KindCode] !== kind) continue;
          if (m.target(i, t)[3] > 0.05) out.push(m.ids[i]);
        }
        return out;
      },
      setTime: (ms) => stage.engine.setFrozenTime(ms),
      loseContext: () => {
        const r = stage.engine.renderer;
        if (r.kind !== 'webgl2') return false;
        const gl = (r as unknown as { gl: WebGL2RenderingContext }).gl;
        const ext = gl.getExtension('WEBGL_lose_context');
        ext?.loseContext();
        return Boolean(ext);
      },
      renderer: () => stage.engine.renderer.kind,
      stageRect: () => {
        const r = host.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height };
      },
      labels: () => overlay.labelCount,
      cursor: () => (stage.cursor >= 0 ? (stage.engine.model?.ids[stage.cursor] ?? null) : null),
      pulses: () => ({ active: queue.active, waiting: queue.waiting, collapsed: queue.collapsed, maxRunning: queue.maxRunning, sparksNow: stage.engine.sparksAt() }),
      pose: (id) => {
        const m = stage.engine.model;
        const i = m?.index.get(id);
        if (!m || i === undefined) return null;
        m.evalNode(i, stage.engine.sceneNow(), t);
        return { x: t[0], y: t[1], s: t[2], a: t[3] };
      },
      hoverOf: (id) => {
        const m = stage.engine.model;
        const i = m?.index.get(id);
        if (!m || i === undefined) return null;
        const [alpha, lift] = m.hoverNow(i, stage.engine.sceneNow());
        return { alpha, lift };
      },
      coreLoaded: () => !!stage.coreLayout,
      extrasLoaded: () => stage.extrasReady,
      palette: () => stage.engine.palette.tokens.map((token, k) => ({ token, rgba: [...stage.engine.palette.rgba.slice(k * 4, k * 4 + 4)] })),
    };
    window.__kgBrain = api;
    const onFrame = () => {
      if (!stage.scene) return;
      const now = performance.now();
      if (!api.ready) {
        api.ready = true;
        timings.received = performance.getEntriesByName('kg:payload')[0]?.startTime ?? now;
        timings.firstFrame = now;
        performance.mark('kg:first-frame');
        watching = true;
      }
      const m = stage.engine.model;
      if (watching && m && !m.moving(stage.engine.sceneNow())) {
        watching = false;
        timings.settled = now;
      }
    };
    return {
      onFrame,
      uninstall: () => {
        if (window.__kgBrain === api) delete window.__kgBrain;
      },
    };
  }
  return null;
}
