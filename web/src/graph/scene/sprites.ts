/**
 * Sprites over nodes (W05-16): the agent avatar atlas drawn by the engine.
 *
 * A sprite set is one image (W05's `buildAvatarAtlas` bitmap) and, per node
 * id, the UV origins of up to 4 frames. The engine resolves it against each
 * scene it builds (`resolveSprites`), so the renderers draw from typed arrays
 * in sprite order:
 * - `node`: the node index each sprite sits on (its position, scale and
 *   alpha come from the node, through every transition and the drift);
 * - `uv`: 8 floats per sprite, the 4 frames' u then their v;
 * - `state` and `hover`: the node's state byte and hover-from pair, gathered
 *   whenever the node state changes, so a sprite dims and lifts with its node.
 *   Bit 7 of `state` (`ANIMATE`) marks the sprites that step frames: those of
 *   hovered, chained, selected or focused nodes, at most `maxAnimated`. Every
 *   other sprite holds frame 0.
 *
 * No React, no DOM: the page builds the set and hands it to the engine.
 */
import { FLAG, type SceneModel } from './model';

export const ANIMATE = 128;
/** The flags whose sprites step frames: hover, chain, selected, focus. */
const LIVE = FLAG.hover | FLAG.chain | FLAG.selected | FLAG.focus;
export const SPRITE_FRAMES = 4;

export type SpriteSet = {
  image: ImageBitmap;
  width: number;
  height: number;
  /** One cell's size in UV. */
  du: number;
  dv: number;
  /** node id → the frames' UV origins (1 to 4; fewer repeat the last). */
  frames: Map<string, { u: number; v: number }[]>;
  /** Sprite radius in CSS px at node scale 1. */
  r: number;
  /** Frames per second while animated. */
  fps: number;
  /** At most this many sprites step frames at once (W05 §3.3: 64). */
  maxAnimated: number;
};

export type SpriteData = {
  set: SpriteSet;
  count: number;
  node: Uint32Array;
  uv: Float32Array;
  state: Uint8Array;
  hover: Uint8Array;
  /** How many sprites animate after the last gather. */
  animated: number;
  /** The renderer has uploaded the arrays and image (it clears the flag). */
  dirty: { image: boolean; state: boolean };
};

/** The set's sprites that sit on a node of this scene, in scene order. */
export function resolveSprites(m: SceneModel, set: SpriteSet | null): SpriteData | null {
  if (!set) return null;
  const nodes: number[] = [];
  for (let i = 0; i < m.n; i++) if (set.frames.has(m.ids[i])) nodes.push(i);
  if (!nodes.length) return null;
  const count = nodes.length;
  const uv = new Float32Array(count * 8);
  nodes.forEach((i, k) => {
    const f = set.frames.get(m.ids[i])!;
    for (let j = 0; j < SPRITE_FRAMES; j++) {
      const c = f[Math.min(j, f.length - 1)];
      uv[k * 8 + j] = c.u;
      uv[k * 8 + 4 + j] = c.v;
    }
  });
  const d: SpriteData = { set, count, node: Uint32Array.from(nodes), uv, state: new Uint8Array(count), hover: new Uint8Array(count * 2), animated: 0, dirty: { image: true, state: true } };
  gatherSprites(m, d);
  return d;
}

/** Copy each sprite's node state and hover-from, and mark the ones that animate. */
export function gatherSprites(m: SceneModel, d: SpriteData): void {
  let live = 0;
  for (let k = 0; k < d.count; k++) {
    const i = d.node[k];
    let st = m.state[i] & ~ANIMATE;
    if (st & LIVE && live < d.set.maxAnimated && d.set.fps > 0) {
      st |= ANIMATE;
      live++;
    }
    d.state[k] = st;
    d.hover[k * 2] = m.hoverFrom[i * 2];
    d.hover[k * 2 + 1] = m.hoverFrom[i * 2 + 1];
  }
  d.animated = live;
  d.dirty.state = true;
}

/** The frame a sprite shows at idle-clock time `t` (seconds): 0 unless it animates. */
export function spriteFrame(state: number, t: number, fps: number): number {
  return state & ANIMATE && fps > 0 ? Math.floor(t * fps) % SPRITE_FRAMES : 0;
}
