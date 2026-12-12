/**
 * The Skills tree's scene on W06's engine (W07 §5.4): one instance per tree
 * node (1 + D + G + S), in layout order. Pure: a layout in, a SceneSpec and
 * poses out.
 *
 * - The core: the nucleus (the DOM orb sits over it).
 * - Seats (domain pearls): 12 px solid discs in the seat's tint, glowing 22%.
 * - Groups: 7 px discs in the tint at 70%.
 * - Leaves: dots (radius from the layout); a draft is a dashed ring at 0.7
 *   ink, "needs setup" an outline.
 * - Edges: trunks core to seat (0.35, with particles), limbs seat to group
 *   (0.18), twigs group to leaf (0.12), and `builds_on` (only lit on hover,
 *   at 0.6). Seats, groups and leaves lead their edge, so on growth the edge
 *   draws first and the glyph pops after it.
 * - Colours are palette entries (tokens): seat i takes `--kg-dept-(i mod 8)+1`,
 *   or a department's own chart token in department mode.
 */
import type { SkillsHierarchy, TreeLeaf } from '@/graph/layout/skills-group';
import type { SkillsTreeLayout, TreePose } from '@/graph/layout/skills-radial';
import { BIT, EDGE, KIND, makePose, type Pose, type SceneEdgeSpec, type SceneNodeSpec, type SceneParticleSpec, type SceneSpec } from '@/graph/scene/model';
import { PAL } from '@/graph/scene/palette';

export const TREE_KIND = { core: 0, seat: 1, group: 2, leaf: 3 } as const;
/** Rest alpha by glyph. */
export const REST_ALPHA = { core: 1, seat: 1, group: 0.7, leaf: 1, draft: 0.7 } as const;
const DRIFT = { seat: 0.8, group: 0.9, leaf: 1.0 } as const;
/** Particles: 2 per trunk, at most 24 (W06 §6.4). */
export const PARTICLES_MAX = 24;
/** The core's hit radius: the DOM orb's (about 96 px across). */
export const ORB_R = 48;

export type SkillsScene = {
  spec: SceneSpec;
  layout: SkillsTreeLayout;
  /** TREE_KIND per instance. */
  kind: Uint8Array;
  seat: Int16Array;
  group: Int16Array;
  restAlpha: Float32Array;
  /** The leaf of each instance (null for the core, seats and groups). */
  leaf: (TreeLeaf | null)[];
  ids: string[];
  index: Map<string, number>;
};

const seatPal = (i: number) => PAL.dept + (i % 8);

export function skillsScene(h: SkillsHierarchy, l: SkillsTreeLayout): SkillsScene {
  const leafById = new Map<string, TreeLeaf>();
  for (const s of h.seats) for (const g of s.groups) for (const lf of g.leaves) leafById.set(lf.id, lf);
  const n = l.nodes.length;
  const kind = new Uint8Array(n);
  const seat = new Int16Array(n);
  const group = new Int16Array(n);
  const restAlpha = new Float32Array(n);
  const leaf: (TreeLeaf | null)[] = [];
  const nodes: SceneNodeSpec[] = l.nodes.map((d, i) => {
    seat[i] = d.seat;
    group[i] = d.group;
    const lf = d.kind === 'leaf' ? (leafById.get(d.id) ?? null) : null;
    leaf.push(lf);
    switch (d.kind) {
      case 'core':
        kind[i] = TREE_KIND.core;
        restAlpha[i] = l.mode === 'columns' ? 0 : REST_ALPHA.core;
        return { id: d.id, kind: KIND.nucleus, r: d.r, palette: PAL.accent, drift: 0, rotates: false, bits: 0, parent: null, recent: false, hitR: l.mode === 'columns' ? 0 : ORB_R };
      case 'seat':
        kind[i] = TREE_KIND.seat;
        restAlpha[i] = REST_ALPHA.seat;
        return { id: d.id, kind: KIND.agent, r: d.r, palette: seatPal(d.seat), drift: DRIFT.seat, rotates: false, bits: BIT.lead, parent: d.parent, recent: false };
      case 'group':
        kind[i] = TREE_KIND.group;
        restAlpha[i] = REST_ALPHA.group;
        return { id: d.id, kind: KIND.support, r: d.r, palette: seatPal(d.seat), drift: DRIFT.group, rotates: false, bits: BIT.lead, parent: d.parent, recent: false, hitR: Math.max(d.r, 6) };
      default: {
        kind[i] = TREE_KIND.leaf;
        const draft = lf?.status === 'draft';
        restAlpha[i] = draft ? REST_ALPHA.draft : REST_ALPHA.leaf;
        const bits = BIT.lead | (draft ? BIT.hollow | BIT.dashed : lf?.setup ? BIT.hollow : 0);
        return { id: d.id, kind: KIND.skill, r: d.r, palette: draft ? PAL.ink : seatPal(d.seat), drift: DRIFT.leaf, rotates: false, bits, parent: d.parent, recent: false, hitR: Math.max(d.r + 2, 5) };
      }
    }
  });
  const edges: SceneEdgeSpec[] = [];
  const columns = l.mode === 'columns';
  for (const d of l.nodes) {
    if (!d.parent) continue;
    const pal = seatPal(d.seat);
    if (d.kind === 'seat' && !columns) edges.push({ source: d.parent, target: d.id, kind: EDGE.trunk, palette: pal });
    else if (d.kind === 'group') edges.push({ source: d.parent, target: d.id, kind: EDGE.limb, palette: pal });
    else if (d.kind === 'leaf' && !columns) edges.push({ source: d.parent, target: d.id, kind: EDGE.twig, palette: pal });
  }
  // builds_on: drawn only lit (hover and focus), as the Brain's reads edges.
  for (const [a, b] of h.deps) edges.push({ source: a, target: b, kind: EDGE.reads, palette: PAL.accent });

  const particles: SceneParticleSpec[] = [];
  if (!columns) {
    const trunks = edges.filter((e) => e.kind === EDGE.trunk).slice(0, PARTICLES_MAX / 2);
    trunks.forEach((t, k) => {
      for (const inward of [false, true]) {
        const j = k * 2 + (inward ? 1 : 0);
        particles.push({ source: t.source, target: t.target, inward, periodS: 3.0 + ((j * 0.37) % 1.8), offset: (j * 0.618) % 1, size: 3.5 + ((j * 0.29) % 1), palette: inward ? PAL.ink : PAL.accent });
      }
    });
  }
  const ids = l.nodes.map((d) => d.id);
  return { spec: { nodes, edges, particles }, layout: l, kind, seat, group, restAlpha, leaf, ids, index: new Map(ids.map((id, i) => [id, i])) };
}

/**
 * A layout pose (card px) as an engine pose (px from the card's centre),
 * with each glyph's rest alpha and the search dims folded in.
 */
export function enginePose(scene: SkillsScene, p: TreePose, dim?: Uint8Array, dimAlpha = 0.15): Pose {
  const n = scene.ids.length;
  const out = makePose(n);
  const cx = scene.layout.size.w / 2;
  const cy = scene.layout.size.h / 2;
  // Ghosts (removed nodes shrinking out) sit past the layout; their caller places them.
  const nl = Math.min(n, p.x.length);
  for (let i = 0; i < nl; i++) {
    out.x[i] = p.x[i] - cx;
    out.y[i] = p.y[i] - cy;
    out.s[i] = p.s[i];
    out.a[i] = p.a[i] * scene.restAlpha[i] * (dim && dim[i] ? dimAlpha : 1);
  }
  return out;
}

/**
 * The first arrival (W06 §6.4's order): the core, then seats clockwise from
 * +160 ms, groups from +300 ms, leaves from +420 ms (each with up to 80 ms by
 * hash), springing in; the edges draw ahead of them.
 */
export function entranceTiming(scene: SkillsScene, rest: Pose, arrive: number): { from: Pose; timing: { delay: Float32Array; dur: Float32Array; curve: Uint8Array }; settled: number } {
  const n = scene.ids.length;
  const from = makePose(n);
  const delay = new Float32Array(n);
  const dur = new Float32Array(n).fill(arrive);
  const curve = new Uint8Array(n).fill(3);
  const hash = (id: string) => {
    let h = 0x811c9dc5;
    for (let k = 0; k < id.length; k++) h = Math.imul(h ^ id.charCodeAt(k), 0x01000193);
    return (h >>> 0) / 4294967296;
  };
  let settled = 0;
  for (let i = 0; i < n; i++) {
    from.x[i] = rest.x[i];
    from.y[i] = rest.y[i];
    switch (scene.kind[i]) {
      case TREE_KIND.core:
        from.s[i] = 0.92;
        curve[i] = 2;
        break;
      case TREE_KIND.seat:
        delay[i] = 160 + Math.min(300, scene.seat[i] * 40);
        break;
      case TREE_KIND.group:
        delay[i] = 300 + hash(scene.ids[i]) * 80;
        break;
      default:
        delay[i] = 420 + hash(scene.ids[i]) * 80;
    }
    if (rest.a[i] > 0) settled = Math.max(settled, delay[i] + dur[i]);
  }
  return { from, timing: { delay, dur, curve }, settled };
}
