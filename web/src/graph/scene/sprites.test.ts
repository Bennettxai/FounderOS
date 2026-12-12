import { describe, expect, it } from 'vitest';
import { EasingLut } from './easing';
import { FLAG, KIND, SceneModel, type SceneSpec } from './model';
import { ANIMATE, gatherSprites, resolveSprites, spriteFrame, type SpriteSet } from './sprites';

/**
 * W05-16: the avatar atlas on the engine. Sprites resolve against a scene by
 * node id, carry their node's state and hover-from, and only hovered,
 * chained, selected or focused nodes' sprites step frames, 64 at most.
 */
const ease = new EasingLut();

function scene(agents: number): SceneModel {
  const spec: SceneSpec = {
    nodes: [
      { id: 'core', kind: KIND.nucleus, r: 6, palette: 0, drift: 0, rotates: false, bits: 0, parent: null, recent: false },
      ...Array.from({ length: agents }, (_, i) => ({ id: `agent:a${i}`, kind: KIND.agent, r: 4, palette: 1, drift: 0.8, rotates: false, bits: 0, parent: 'core', recent: false })),
    ],
    edges: [],
    particles: [],
  };
  return new SceneModel(spec, ease);
}

function set(ids: string[], fps = 4): SpriteSet {
  return {
    image: {} as ImageBitmap,
    width: 192,
    height: 48,
    du: 0.25,
    dv: 1,
    frames: new Map(ids.map((id) => [id, [0, 1, 2, 3].map((f) => ({ u: f * 0.25, v: 0 }))])),
    r: 7,
    fps,
    maxAnimated: 64,
  };
}

describe('sprites', () => {
  it('resolve only the nodes the scene has, in scene order, with 4 frames each', () => {
    const m = scene(3);
    const d = resolveSprites(m, set(['agent:a2', 'agent:a0', 'agent:gone']))!;
    expect(d.count).toBe(2);
    expect([...d.node]).toEqual([1, 3]);
    expect([...d.uv.subarray(0, 8)]).toEqual([0, 0.25, 0.5, 0.75, 0, 0, 0, 0]);
    expect(resolveSprites(m, set(['agent:gone']))).toBeNull();
    expect(resolveSprites(m, null)).toBeNull();
  });

  it('a sprite with fewer frames repeats its last', () => {
    const m = scene(1);
    const s = set([]);
    s.frames.set('agent:a0', [{ u: 0.5, v: 0 }]);
    const d = resolveSprites(m, s)!;
    expect([...d.uv.subarray(0, 4)]).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  it('carry their node state and hover-from; only live nodes animate, 64 at most', () => {
    const m = scene(100);
    const d = resolveSprites(m, set(m.ids.filter((id) => id.startsWith('agent:'))))!;
    expect(d.animated).toBe(0);
    m.setFlag(FLAG.focus, (i) => i > 0);
    m.hoverFrom[2] = 200;
    gatherSprites(m, d);
    expect(d.animated).toBe(64);
    expect(d.state[0] & ANIMATE).toBeTruthy();
    expect(d.state[0] & FLAG.focus).toBeTruthy();
    expect(d.state[99] & ANIMATE).toBe(0);
    expect(d.hover[0]).toBe(200);
    expect(d.dirty.state).toBe(true);
  });

  it('hold frame 0 unless animated, and under reduced motion (fps 0)', () => {
    expect(spriteFrame(0, 10.6, 4)).toBe(0);
    expect(spriteFrame(ANIMATE, 0.6, 4)).toBe(2);
    expect(spriteFrame(ANIMATE, 1.1, 4)).toBe(0);
    expect(spriteFrame(ANIMATE, 0.6, 0)).toBe(0);
    const m = scene(2);
    const d = resolveSprites(m, set(['agent:a0', 'agent:a1'], 0))!;
    m.setFlag(FLAG.focus, () => true);
    gatherSprites(m, d);
    expect(d.animated).toBe(0);
  });
});
