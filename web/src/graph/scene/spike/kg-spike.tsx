/**
 * The engine spike page, `/__kg-spike` (W06-11). Test builds only: main.tsx
 * mounts it when VITE_FOS_TEST_HOOKS=1, and a production build drops it.
 *
 * It renders the Brain fixtures on the engine with the motion of §6, with no
 * product chrome: the stage fills the first screen and a plain block below it
 * gives the page something to scroll.
 *
 * Query: `fixture` = brain-230 | brain-530 (default) | brain-1000 (the
 * brain-530 org layer with the 1,000-page dive behind the core), plus the
 * test hooks `kgTime` and `kgRenderer`.
 */
import { useEffect, useRef } from 'react';
import type { GraphPayload } from '../../types';
import { BrainStage } from '../brain-stage';
import { readHookOptions } from '../hooks';
import type { KindCode } from '../model';
import { KIND_NAMES } from '../model';

export type SpikeApi = {
  ready: boolean;
  error: string | null;
  fixture: string;
  /** Page-clock ms: last payload received, first frame after it, entrance settled. */
  timings: { received: number; firstFrame: number; settled: number };
  mode(): string;
  focused(): number;
  seats(): number;
  focus(i: number): void;
  step(dir: 1 | -1): void;
  home(): void;
  openCore(): void;
  hover(id: string | null): void;
  /** Client coordinates of a node's target position. */
  nodeAt(id: string): { x: number; y: number; r: number } | null;
  /** Ids of nodes visible in the current pose, optionally of one kind. */
  ids(kind?: string): string[];
  setTime(ms: number | null): void;
  loseContext(): boolean;
  renderer(): string;
  stageRect(): { x: number; y: number; w: number; h: number };
};

declare global {
  interface Window {
    __kgSpike?: SpikeApi;
  }
}

/**
 * The fixtures are served beside the test build, never bundled: the perf-gl
 * web server copies web/tests/fixtures/graph/brain-*.json into
 * <outDir>/__kg-fixtures/ (playwright.config.ts). So no build, with or
 * without the flag, carries them.
 */
const FX = '/__kg-fixtures';
const FIXTURES: Record<string, { rest: string; core: string | null }> = {
  'brain-230': { rest: `${FX}/brain-230.json`, core: null },
  'brain-530': { rest: `${FX}/brain-530.json`, core: null },
  'brain-1000': { rest: `${FX}/brain-530.json`, core: `${FX}/brain-1000.json` },
};

export function KgSpike() {
  const stageRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // Where the engine's own load starts (the app bundle has booted by now).
    performance.mark('kg:mount');
    const host = stageRef.current!;
    const q = new URLSearchParams(location.search);
    const fixture = FIXTURES[q.get('fixture') ?? ''] ? q.get('fixture')! : 'brain-530';
    const hooks = readHookOptions();
    const timings = { received: 0, firstFrame: 0, settled: 0 };
    let loaded = false;
    let watchingEntrance = false;
    const stage: BrainStage = new BrainStage(host, {
      renderer: hooks.renderer,
      frozenTime: hooks.frozenTime,
      onFrame: () => {
        if (!loaded) return;
        const now = performance.now();
        if (!timings.firstFrame) {
          timings.firstFrame = now;
          performance.mark('kg:first-frame');
          watchingEntrance = true;
        }
        const m = stage.engine.model;
        if (watchingEntrance && m && !m.moving(stage.engine.sceneNow())) {
          watchingEntrance = false;
          timings.settled = now;
          performance.mark('kg:settled');
        }
      },
    });
    const api: SpikeApi = {
      ready: false,
      error: null,
      fixture,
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
        const t = m.target(i, new Float32Array(4));
        const rect = host.getBoundingClientRect();
        return { x: rect.left + stage.engine.cssW / 2 + t[0], y: rect.top + stage.engine.cssH / 2 + t[1], r: m.hitR[i] * t[2] };
      },
      ids: (kind) => {
        const m = stage.engine.model;
        if (!m) return [];
        const t = new Float32Array(4);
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
    };
    window.__kgSpike = api;

    let cancelled = false;
    (async () => {
      const src = FIXTURES[fixture];
      const res = await fetch(src.rest);
      if (!res.ok) throw new Error(`fixture ${src.rest}: ${res.status}`);
      const text = await res.text();
      const restReceived = performance.now();
      const payload = JSON.parse(text) as GraphPayload;
      await stage.load(payload, src.core ? { url: src.core } : { payload });
      if (cancelled) return;
      timings.received = Math.max(restReceived, stage.layouts.lastReceived);
      performance.mark('kg:payload', { startTime: timings.received });
      loaded = true;
      // The scene is set; its first frame is drawn on the next animation frame.
      stage.engine.kick(true);
      api.ready = true;
    })().catch((e: unknown) => {
      api.error = String(e);
    });
    return () => {
      cancelled = true;
      stage.destroy();
      delete window.__kgSpike;
    };
  }, []);

  return (
    <div data-testid="kg-spike" style={{ background: 'var(--g-bg)', color: 'var(--g-ink)', minHeight: '100vh' }}>
      <section
        ref={stageRef}
        data-testid="kg-stage"
        aria-label="Brain graph"
        style={{
          position: 'relative',
          height: '100vh',
          overflow: 'hidden',
          // The static ground (§6.2): a centre glow in the accent at 10%, transparent by 55%.
          backgroundImage: 'radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--kg-accent) 10%, transparent), transparent 55%)',
        }}
      />
      <div data-testid="kg-below" style={{ height: '150vh' }} />
    </div>
  );
}
