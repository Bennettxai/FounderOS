/**
 * Test builds only (VITE_FOS_TEST_HOOKS=1): `window.__skillsTree`, so the
 * GPU specs can count instances, step the frozen clock, sample a node's
 * growth and read the stage's state. Every name sits inside `if (HOOKS)`, so
 * a production build carries none of it (tests/unit/test-hooks-stripped).
 */
import { HOOKS } from '@/graph/scene/hooks';
import type { SkillsStage } from './stage';
import { TREE_KIND } from './scene';

export type SkillsTreeHooks = {
  counts(): { instances: number; core: number; seats: number; groups: number; leaves: number; mode: string; k: number };
  setTime(ms: number | null): void;
  now(): number;
  sample(id: string): ReturnType<SkillsStage['sample']>;
  growing(): { running: number; pending: number };
  focus(): { seat: number; group: number };
  ids(): string[];
  positions(): Record<string, [number, number]>;
  bursting(): number;
  timings(): { load: number; firstFrame: number; settled: number };
  /** The host's box in client px (for pointer moves). */
  rect(): { x: number; y: number; w: number; h: number };
  replay(): ReturnType<SkillsStage['replayState']>;
};

declare global {
  interface Window {
    __skillsTree?: SkillsTreeHooks;
  }
}

export function installSkillsHooks(get: () => SkillsStage | null): () => void {
  if (HOOKS) {
    const api: SkillsTreeHooks = {
      counts() {
        const s = get();
        const sc = s?.scene;
        const m = s?.engine.model;
        const n = (k: number) => (sc ? sc.kind.filter((x) => x === k).length : 0);
        return { instances: m?.n ?? 0, core: n(TREE_KIND.core), seats: n(TREE_KIND.seat), groups: n(TREE_KIND.group), leaves: n(TREE_KIND.leaf), mode: s?.layout?.mode ?? '', k: s?.layout?.k ?? 0 };
      },
      setTime(ms) {
        get()?.engine.setFrozenTime(ms);
      },
      now() {
        return get()?.engine.sceneNow() ?? 0;
      },
      sample(id) {
        return get()?.sample(id) ?? null;
      },
      growing() {
        return get()?.growing() ?? { running: 0, pending: 0 };
      },
      focus() {
        const s = get();
        return { seat: s?.focusSeat ?? -1, group: s?.isoGroup ?? -1 };
      },
      ids() {
        return get()?.scene?.ids ?? [];
      },
      positions() {
        const s = get();
        const out: Record<string, [number, number]> = {};
        if (!s?.scene) return out;
        const t = new Float32Array(4);
        s.scene.ids.forEach((id, i) => {
          s.targetPx(i, t);
          out[id] = [Math.round(t[0] * 100) / 100, Math.round(t[1] * 100) / 100];
        });
        return out;
      },
      timings() {
        return { ...(get()?.timings ?? { load: 0, firstFrame: 0, settled: 0 }) };
      },
      rect() {
        const r = get()?.engine.host.getBoundingClientRect();
        return { x: r?.left ?? 0, y: r?.top ?? 0, w: r?.width ?? 0, h: r?.height ?? 0 };
      },
      replay() {
        return get()!.replayState();
      },
      bursting() {
        const m = get()?.engine.model;
        if (!m) return 0;
        const T = get()!.engine.sceneNow();
        let k = 0;
        for (let i = 0; i < m.n; i++) if (m.burstAt(i, T)[1] > 0) k++;
        return k;
      },
    };
    window.__skillsTree = api;
    return () => {
      if (window.__skillsTree === api) delete window.__skillsTree;
    };
  }
  return () => undefined;
}
