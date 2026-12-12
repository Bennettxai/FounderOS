/**
 * The Brain's scene: the node universe and the poses the engine moves
 * between (§6.1, §6.4). Pure: layouts in, a SceneSpec and Float32Array poses
 * out.
 *
 * The universe is every node any pose shows: the constellation (first, it
 * turns), the core, the seats, agents, "+N", skills, files, support agents,
 * and the dive's folders and pages. A pose gives each a target; nodes a pose
 * doesn't show get alpha 0 where they are (or at the centre, for the dive).
 */
import type { BrainFocusLayout } from '../layout/brain-focus';
import { GLYPH, type BrainNode, type BrainRadialLayout } from '../layout/brain-radial';
import type { CoreLayout } from '../layout/brain-core';
import { ORG_DIM } from '../layout/brain-core';
import { CURVE } from './easing';
import { BIT, EDGE, KIND, makePose, type KindCode, type Pose, type SceneEdgeSpec, type SceneNodeSpec, type SceneParticleSpec, type SceneSpec, type Timing } from './model';
import { PAL } from './palette';

/** Rest alpha by kind: files are quiet dots that brighten with recency. */
/** Skills are full strength (their thin rings need it for 3:1 on every ground, W06-27); drafts are 0.7 ink (§6.1). */
const REST_ALPHA: Record<string, number> = { nucleus: 1, seat: 0.95, agent: 1, more: 0.85, skill: 1, draft: 0.7, file: 0.5, fileRecent: 0.9, support: 0.7, folder: 0.9, coreFile: 0.55 };
const DRIFT: Partial<Record<KindCode, number>> = { [KIND.agent]: 0.8, [KIND.more]: 0.8, [KIND.skill]: 1.0, [KIND.file]: 1.2, [KIND.support]: 0.8, [KIND.page]: 1.2 };
/** Particles (§6.4): 2 per trunk, at most 24, only the first 12 trunks past 12 departments. */
export const PARTICLES_MAX = 24;
/** The nucleus glyph (§6.2): a 10 px dot. */
export const NUCLEUS_R = 5;

export type BrainScene = {
  spec: SceneSpec;
  rest: BrainRadialLayout;
  core: CoreLayout | null;
  /** Where each universe node came from: the rest set, the dive, or a department's focus extras. */
  source: ('rest' | 'core' | 'focus')[];
  /** Department index per node (-1: none). */
  dept: Int16Array;
  kind: Uint8Array;
};

const deptPal = (d: number) => PAL.dept + (d % 8);

function restKind(n: BrainNode): KindCode {
  switch (n.kind) {
    case 'core':
      return KIND.nucleus;
    case 'seat':
      return KIND.seat;
    case 'agent':
      return KIND.agent;
    case 'more':
      return KIND.more;
    case 'skill':
      return KIND.skill;
    case 'file':
      return KIND.file;
    case 'support':
      return KIND.support;
    case 'folder':
      return KIND.folder;
    default:
      return KIND.coreFile;
  }
}

/**
 * A department's focus extras (W06-19, `/brain/focus/{id}`): the agents, skills and files the rest
 * set leaves out. They live in the universe hidden at their seat and show only in that focus.
 */
export type FocusExtra = {
  dept: number;
  nodes: { id: string; kind: 'agent' | 'skill' | 'file'; draft: boolean }[];
  edges: { source: string; target: string; kind: 'limb' | 'twig' }[];
};

/** Build the universe from the rest layout and, when loaded, the dive and any focus extras (appended last). */
export function brainScene(rest: BrainRadialLayout, core: CoreLayout | null = null, extras: readonly FocusExtra[] = []): BrainScene {
  const nodes: SceneNodeSpec[] = [];
  const source: ('rest' | 'core' | 'focus')[] = [];
  const dept: number[] = [];
  const kinds: number[] = [];
  const add = (n: SceneNodeSpec, from: 'rest' | 'core' | 'focus', d: number) => {
    nodes.push(n);
    source.push(from);
    dept.push(d);
    kinds.push(n.kind);
  };
  const turning = rest.nodes.filter((n) => n.kind === 'folder' || n.kind === 'core-file');
  const still = rest.nodes.filter((n) => n.kind !== 'folder' && n.kind !== 'core-file');
  for (const n of [...turning, ...still]) {
    const kind = restKind(n);
    let palette: number;
    let bits = 0;
    let r = n.r;
    let hitR: number | undefined;
    switch (kind) {
      case KIND.nucleus:
        palette = PAL.accent;
        r = NUCLEUS_R;
        hitR = n.r;
        break;
      case KIND.seat:
        palette = deptPal(n.dept);
        bits = BIT.hollow | BIT.thinRing | BIT.fill;
        break;
      case KIND.agent:
      case KIND.more:
        palette = deptPal(n.dept);
        break;
      case KIND.skill:
        palette = n.draft ? PAL.ink : deptPal(n.dept);
        bits = BIT.hollow | (n.draft ? BIT.dashed : 0);
        break;
      case KIND.file:
        palette = PAL.ink;
        break;
      case KIND.support:
        palette = PAL.muted;
        break;
      case KIND.folder:
        palette = PAL.accent;
        break;
      default:
        palette = PAL.muted;
    }
    add({ id: n.id, kind, r, palette, drift: DRIFT[kind] ?? 0, rotates: n.kind === 'folder' || n.kind === 'core-file', bits, parent: n.parent, recent: n.recent, hitR }, 'rest', n.dept);
  }
  if (core) {
    for (const f of core.folders) add({ id: `dive:${f.id}`, kind: KIND.pageFolder, r: f.r, palette: PAL.accent, drift: 0, rotates: false, bits: BIT.hollow, parent: null, recent: false }, 'core', -1);
    for (const p of core.pages) add({ id: `dive:${p.id}`, kind: KIND.page, r: p.r, palette: PAL.ink, drift: DRIFT[KIND.page]!, rotates: false, bits: 0, parent: `dive:${p.folder}`, recent: false }, 'core', -1);
  }

  // Focus extras: hidden at their seat until their department is focused.
  const fileR = rest.nodes.find((n) => n.kind === 'file')?.r ?? GLYPH.skill;
  const have = new Set(nodes.map((n) => n.id));
  for (const x of extras) {
    for (const n of x.nodes) {
      if (have.has(n.id)) continue;
      have.add(n.id);
      const kind = n.kind === 'agent' ? KIND.agent : n.kind === 'skill' ? KIND.skill : KIND.file;
      const palette = n.kind === 'file' ? PAL.ink : n.kind === 'skill' && n.draft ? PAL.ink : deptPal(x.dept);
      const bits = n.kind === 'skill' ? BIT.hollow | (n.draft ? BIT.dashed : 0) : 0;
      const r = n.kind === 'agent' ? GLYPH.agent : n.kind === 'skill' ? GLYPH.skill : fileR;
      add({ id: n.id, kind, r, palette, drift: DRIFT[kind] ?? 0, rotates: false, bits, parent: null, recent: false }, 'focus', x.dept);
    }
  }

  const edges: SceneEdgeSpec[] = [];
  const deptOf = new Map(rest.nodes.map((n) => [n.id, n.dept]));
  for (const e of rest.edges) {
    const d = deptOf.get(e.target) ?? -1;
    const kind = e.kind === 'trunk' ? EDGE.trunk : e.kind === 'limb' ? EDGE.limb : e.kind === 'twig' ? EDGE.twig : EDGE.reads;
    edges.push({ source: e.source, target: e.target, kind, palette: kind === EDGE.reads ? PAL.accent : d >= 0 ? deptPal(d) : PAL.edge });
  }
  if (core) for (const e of core.edges) edges.push({ source: `dive:${e.source}`, target: `dive:${e.target}`, kind: e.kind === 'related' ? EDGE.related : EDGE.cites, palette: PAL.edge });
  const drawn = new Set(edges.map((e) => `${e.source}>${e.target}`));
  for (const x of extras) {
    for (const e of x.edges) {
      const k = `${e.source}>${e.target}`;
      if (drawn.has(k) || !have.has(e.source) || !have.has(e.target)) continue;
      drawn.add(k);
      edges.push({ source: e.source, target: e.target, kind: e.kind === 'limb' ? EDGE.limb : EDGE.twig, palette: deptPal(x.dept) });
    }
  }

  // Particles: 2 per trunk (out in the accent, in in ink), on the first 12 trunks.
  const particles: SceneParticleSpec[] = [];
  const trunks = rest.edges.filter((e) => e.kind === 'trunk').slice(0, PARTICLES_MAX / 2);
  trunks.forEach((t, k) => {
    for (const inward of [false, true]) {
      const j = k * 2 + (inward ? 1 : 0);
      particles.push({ source: t.source, target: t.target, inward, periodS: 3.0 + ((j * 0.37) % 1.8), offset: (j * 0.618) % 1, size: 3.5 + ((j * 0.29) % 1), palette: inward ? PAL.ink : PAL.accent });
    }
  });

  return { spec: { nodes, edges, particles }, rest, core, source, dept: Int16Array.from(dept), kind: Uint8Array.from(kinds) };
}

const ix = (scene: BrainScene) => new Map(scene.spec.nodes.map((n, i) => [n.id, i]));

/** The rest pose (§6.1). */
export function restPose(scene: BrainScene): Pose {
  const n = scene.spec.nodes.length;
  const p = makePose(n);
  const { centre } = scene.rest;
  const byId = new Map(scene.rest.nodes.map((x) => [x.id, x]));
  scene.spec.nodes.forEach((s, i) => {
    if (scene.source[i] === 'core') {
      p.x[i] = 0;
      p.y[i] = 0;
      p.s[i] = 0;
      p.a[i] = 0;
      return;
    }
    if (scene.source[i] === 'focus') {
      // A focus extra rests folded into its seat, unseen.
      const seat = scene.rest.seats[scene.dept[i]];
      const at = seat ? byId.get(seat.id) : undefined;
      p.x[i] = at ? at.x - centre.x : 0;
      p.y[i] = at ? at.y - centre.y : 0;
      p.s[i] = 0.6;
      p.a[i] = 0;
      return;
    }
    const b = byId.get(s.id)!;
    p.x[i] = b.x - centre.x;
    p.y[i] = b.y - centre.y;
    p.s[i] = 1;
    p.a[i] = s.kind === KIND.file ? (b.recent ? REST_ALPHA.fileRecent : REST_ALPHA.file) : b.kind === 'skill' && b.draft ? REST_ALPHA.draft : (REST_ALPHA[b.kind === 'core' ? 'nucleus' : b.kind === 'core-file' ? 'coreFile' : b.kind] ?? 1);
    // Phones hide the canopy file band (W06-36).
    if (scene.rest.phone && s.kind === KIND.file) p.a[i] = 0;
  });
  return p;
}

/** The core open (§6.4): the org layer dims to 0.06, the constellation gives way, pages at their slots. */
export function corePose(scene: BrainScene): { pose: Pose; delay: Float32Array } {
  const p = restPose(scene);
  const n = p.x.length;
  const delay = new Float32Array(n);
  const core = scene.core;
  const { centre } = scene.rest;
  const pages = core ? new Map(core.pages.map((x) => [`dive:${x.id}`, x])) : new Map();
  const folders = core ? new Map(core.folders.map((x) => [`dive:${x.id}`, x])) : new Map();
  for (let i = 0; i < n; i++) {
    const k = scene.kind[i];
    const id = scene.spec.nodes[i].id;
    if (scene.source[i] === 'core') {
      const pg = pages.get(id);
      const f = folders.get(id);
      const at = pg ?? f;
      if (!at) continue;
      p.x[i] = at.x - centre.x;
      p.y[i] = at.y - centre.y;
      p.s[i] = 1;
      p.a[i] = pg ? 0.8 : 0.9;
      // Pages fly out delayed by distance (0 to 240 ms); folders arrive at +400 ms.
      delay[i] = pg ? 240 * pg.reach : 400;
    } else if (k === KIND.folder || k === KIND.coreFile) {
      p.a[i] = 0;
      p.s[i] = 0.6;
    } else if (k !== KIND.nucleus) {
      p.a[i] *= ORG_DIM;
    }
  }
  return { pose: p, delay };
}

/** The focus pose from brain-focus.ts. */
export function focusPose(scene: BrainScene, f: BrainFocusLayout): { pose: Pose; delay: Float32Array } {
  const p = restPose(scene);
  const n = p.x.length;
  const delay = new Float32Array(n);
  const { centre } = scene.rest;
  for (let i = 0; i < n; i++) {
    if (scene.source[i] === 'core') continue;
    const fp = f.poses.get(scene.spec.nodes[i].id);
    if (!fp) continue;
    p.x[i] = fp.x - centre.x;
    p.y[i] = fp.y - centre.y;
    if (scene.source[i] === 'focus') {
      // An extra takes its kind's rest strength in the focus that shows it.
      const k = scene.kind[i];
      const base = k === KIND.file ? REST_ALPHA.file : k === KIND.skill && (scene.spec.nodes[i].bits & BIT.dashed) !== 0 ? REST_ALPHA.draft : 1;
      p.s[i] = fp.scale;
      p.a[i] = base * fp.alpha;
    } else {
      p.s[i] *= fp.scale;
      p.a[i] *= fp.alpha;
    }
    delay[i] = fp.delay;
  }
  return { pose: p, delay };
}

/**
 * The entrance (§6.4): from nothing to the rest pose. The core at t0
 * (420 ms, ease-enter), seats from +160 ms clockwise (40 ms apart, capped at
 * 300 ms, spring), agents from +360 ms and skills from +520 ms (spring, each
 * with up to 80 ms by hash), files from +680 ms (320 ms, ease-enter, scaling
 * up from 0.6). Settled by 1,500 ms.
 */
export function entrance(scene: BrainScene, rest: Pose, durs: { arrive: number }): { from: Pose; timing: Timing; settled: number } {
  const n = rest.x.length;
  const from = makePose(n);
  const delay = new Float32Array(n);
  const dur = new Float32Array(n).fill(durs.arrive);
  const curve = new Uint8Array(n).fill(CURVE.spring);
  const hash = (i: number) => {
    let h = 0x811c9dc5;
    const id = scene.spec.nodes[i].id;
    for (let k = 0; k < id.length; k++) h = Math.imul(h ^ id.charCodeAt(k), 0x01000193);
    return (h >>> 0) / 4294967296;
  };
  let settled = 0;
  for (let i = 0; i < n; i++) {
    from.x[i] = rest.x[i];
    from.y[i] = rest.y[i];
    from.s[i] = 0;
    from.a[i] = 0;
    const k = scene.kind[i];
    const d = scene.dept[i];
    switch (k) {
      case KIND.nucleus:
        from.s[i] = 0.92;
        curve[i] = CURVE.enter;
        break;
      case KIND.folder:
      case KIND.coreFile:
        delay[i] = 80 + hash(i) * 200;
        curve[i] = CURVE.enter;
        break;
      case KIND.seat:
        delay[i] = 160 + Math.min(300, d * 40);
        break;
      case KIND.agent:
      case KIND.more:
      case KIND.support:
        delay[i] = 360 + hash(i) * 80;
        break;
      case KIND.skill:
        delay[i] = 520 + hash(i) * 80;
        break;
      case KIND.file:
        from.s[i] = 0.6;
        delay[i] = 680 + hash(i) * 80;
        dur[i] = 320;
        curve[i] = CURVE.enter;
        break;
      default:
        // Dive nodes stay hidden.
        dur[i] = 1;
    }
    if (rest.a[i] > 0) settled = Math.max(settled, delay[i] + dur[i]);
  }
  return { from, timing: { delay, dur, curve }, settled };
}

/** Index lookup for callers that hold ids. */
export function sceneIndex(scene: BrainScene): Map<string, number> {
  return ix(scene);
}
