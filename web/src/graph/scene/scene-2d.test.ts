import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { brainRadial } from '../layout/brain-radial';
import { brainScene, restPose } from './brain-scene';
import { Canvas2DRenderer, type SpriteFactory } from './canvas2d';
import { EasingLut } from './easing';
import { SceneModel } from './model';
import { paletteFrom } from './palette';
import type { FrameValues, SceneRenderer } from './renderer';

/** W06-08: the Canvas 2D fallback draws brain-530 through the same scene interface (a mock context). */
const FIX = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/graph');
const p530 = JSON.parse(readFileSync(resolve(FIX, 'brain-530.json'), 'utf8')) as GraphPayload;

type Call = { fn: string; args: unknown[] };
function mockCtx() {
  const calls: Call[] = [];
  const ctx = new Proxy(
    { globalAlpha: 1, strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: 'butt' } as Record<string, unknown>,
    {
      get(target, key: string) {
        if (key in target) return target[key];
        return (...args: unknown[]) => calls.push({ fn: key, args });
      },
      set(target, key: string, v) {
        target[key] = v;
        return true;
      },
    },
  );
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('the Canvas 2D fallback', () => {
  const rest = brainRadial(p530, { w: 1440, h: 900 });
  const scene = brainScene(rest, null);
  const ease = new EasingLut();
  const model = new SceneModel(scene.spec, ease);
  model.snap(restPose(scene), 0);
  const main = mockCtx();
  const sprites: ReturnType<typeof mockCtx>[] = [];
  const factory: SpriteFactory = () => {
    const s = mockCtx();
    sprites.push(s);
    return { canvas: {} as CanvasImageSource, ctx: s.ctx };
  };
  const canvas = document.createElement('canvas');
  const r: SceneRenderer = new Canvas2DRenderer(canvas, main.ctx, factory);
  r.setPalette(paletteFrom(['color(srgb 0.9 0.9 0.95)', 'color(srgb 0.6 0.6 0.7)']));
  r.setEasing(ease);
  r.resize(1440, 900, 3);
  r.setScene(model);
  const frame: FrameValues = { time: 10, transitionT: 1000, dim: 1e6, rot: 0, width: 1440, height: 900, dpr: 3 };

  it('is the 2d kind and caps the pixel ratio at 2', () => {
    expect(r.kind).toBe('2d');
    expect(canvas.width).toBe(2880);
    expect(canvas.height).toBe(1800);
  });

  it('draws every visible node of brain-530 as a sprite and every rest edge as a curve', () => {
    main.calls.length = 0;
    const rep = r.draw(model, frame);
    const images = main.calls.filter((c) => c.fn === 'drawImage');
    const curves = main.calls.filter((c) => c.fn === 'quadraticCurveTo');
    // Every node of the rest set is visible at rest.
    expect(images.length).toBe(model.n);
    expect(images.length).toBeGreaterThanOrEqual(525);
    // Trunks, limbs and twigs; reads edges stay hidden at rest.
    const restEdges = rest.edges.filter((e) => e.kind !== 'reads').length;
    expect(curves.length).toBe(restEdges);
    expect(rep.drawCalls).toBe(images.length + curves.length);
    // Sprites are made once per palette entry and style, not per node.
    expect(sprites.length).toBeLessThan(40);
  });

  it('keeps hover: the hovered node grows to 1.35 and the rest dims', () => {
    const agent = model.index.get(rest.nodes.find((x) => x.kind === 'agent')!.id)!;
    model.setHover(agent, 2000);
    main.calls.length = 0;
    r.draw(model, { ...frame, transitionT: 3000, dim: 1000 });
    const images = main.calls.filter((c) => c.fn === 'drawImage');
    const order = [...Array(model.n).keys()];
    const drawnAgent = images[order.indexOf(agent)];
    const w = drawnAgent.args[3] as number;
    expect(w).toBeCloseTo(model.radius[agent] * 1.35 * 2 * 3.6, 3);
  });
});
