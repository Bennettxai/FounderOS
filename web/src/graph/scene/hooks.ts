/**
 * Test hooks (W06-09), built in only with VITE_FOS_TEST_HOOKS=1.
 *
 * `HOOKS` is a build-time constant, so a production build drops every
 * branch it guards: the stats global, the frozen clock and the renderer
 * override are absent from `dist` (tests/unit/test-hooks-stripped.test.ts).
 * Keep every hook name inside an `if (HOOKS)` block.
 */
import type { RendererKind } from './renderer';

export const HOOKS: boolean = import.meta.env.VITE_FOS_TEST_HOOKS === '1';

export type KgStats = {
  /** Frames drawn since the engine started. */
  frames: number;
  /** Main-thread ms of each frame (engine work), since the last reset. */
  cpu: number[];
  /** GPU ms of each frame from the timer query, since the last reset. */
  gpu: number[];
  drawCalls: number;
  instances: number;
  uniformWrites: number;
  /** The most uniform writes in one frame since the last reset. */
  uniformWritesMax: number;
  drawCallsMax: number;
  renderer: RendererKind | null;
  /** Edges visible now, by kind (computed on read). */
  edgesByKind: Record<string, number>;
  /** The last resize: its backing size and whether it drew in the same frame as the resize. */
  resize: { css: [number, number]; backing: [number, number]; drewInCallback: boolean; count: number };
  /** A hash of every node's target position (changes only with the layout). */
  positionHash: string;
  /** Layout spans on the main thread (ms), by name. */
  layout: { name: string; ms: number; where: 'main' | 'worker' }[];
  /** Main-thread ms of each move's start (focus, home, open): the work an input does before the frames. */
  actions: { name: string; ms: number }[];
  /** Ingest pulse sparks: fired since the engine started, and the most running at once. */
  sparksFired: number;
  sparksMax: number;
  /** Sprites over nodes in the current scene (W05-16: agent avatars from the atlas), and how many step frames. */
  sprites: number;
  spritesAnimated: number;
  reset(): void;
};

declare global {
  interface Window {
    __kgStats?: KgStats;
  }
}

export type HookOptions = { frozenTime: number | null; renderer: RendererKind | null; particles: boolean };

/** The test-only query options, or nothing in a production build. */
export function readHookOptions(): HookOptions {
  if (HOOKS) {
    const q = new URLSearchParams(location.search);
    const t = q.get('kgTime');
    const r = q.get('kgRenderer');
    return {
      frozenTime: t !== null && t !== '' && Number.isFinite(Number(t)) ? Number(t) : null,
      renderer: r === '2d' || r === 'webgl2' ? r : null,
      // ?kgParticles=0 holds the idle particles back (W06-40 measures the rest of idle without them).
      particles: q.get('kgParticles') !== '0',
    };
  }
  return { frozenTime: null, renderer: null, particles: true };
}

/** Make (or reuse) window.__kgStats; null in a production build. */
export function installStats(): KgStats | null {
  if (HOOKS) {
    const w = window as unknown as { __kgStats?: KgStats };
    if (w.__kgStats) return w.__kgStats;
    const s: KgStats = {
      frames: 0,
      cpu: [],
      gpu: [],
      drawCalls: 0,
      instances: 0,
      uniformWrites: 0,
      uniformWritesMax: 0,
      drawCallsMax: 0,
      renderer: null,
      edgesByKind: {},
      resize: { css: [0, 0], backing: [0, 0], drewInCallback: false, count: 0 },
      positionHash: '',
      layout: [],
      actions: [],
      sparksFired: 0,
      sparksMax: 0,
      sprites: 0,
      spritesAnimated: 0,
      reset() {
        s.cpu = [];
        s.gpu = [];
        s.uniformWritesMax = 0;
        s.drawCallsMax = 0;
        s.layout = [];
        s.actions = [];
      },
    };
    w.__kgStats = s;
    return s;
  }
  return null;
}

/** Time a move's main-thread start in test builds; just run it otherwise. */
export function timed<T>(name: string, fn: () => T): T {
  if (HOOKS) {
    const t0 = performance.now();
    const out = fn();
    installStats()?.actions.push({ name, ms: performance.now() - t0 });
    return out;
  }
  return fn();
}
