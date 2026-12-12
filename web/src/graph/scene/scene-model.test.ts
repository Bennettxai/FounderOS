import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { brainCore } from '../layout/brain-core';
import { brainRadial } from '../layout/brain-radial';
import { brainFocus } from '../layout/brain-focus';
import { brainScene, focusPose, restPose } from './brain-scene';
import { CURVE, EasingLut } from './easing';
import { EDGE, FLAG, KIND, NODE_TEX_W, SceneModel, makePose, type SceneSpec } from './model';

/**
 * W06-03: 1,000 nodes and 1,500 edges build in 8 ms in Node (median of 20),
 * buffer lengths are exact, and a hover or focus update keeps every buffer.
 */
const FIX = resolve(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/graph');
const load = (name: string) => JSON.parse(readFileSync(resolve(FIX, name), 'utf8')) as GraphPayload;
const size = { w: 1440, h: 900 };
const ease = new EasingLut();

/** The dive of brain-1000 as a scene: 1,000 nodes, 1,500 edges. */
function diveSpec(): { spec: SceneSpec; pose: ReturnType<typeof makePose> } {
  const core = brainCore(load('brain-1000.json'), size);
  const spec: SceneSpec = {
    nodes: [
      ...core.folders.map((f) => ({ id: f.id, kind: KIND.pageFolder, r: f.r, palette: 3, drift: 0, rotates: false, bits: 1, parent: null, recent: false })),
      ...core.pages.map((p) => ({ id: p.id, kind: KIND.page, r: p.r, palette: 0, drift: 1.2, rotates: false, bits: 0, parent: p.folder, recent: false })),
    ],
    edges: core.edges.map((e) => ({ source: e.source, target: e.target, kind: e.kind === 'related' ? EDGE.related : EDGE.cites, palette: 2 })),
    particles: [],
  };
  const pose = makePose(spec.nodes.length);
  const at = [...core.folders, ...core.pages];
  at.forEach((x, i) => {
    pose.x[i] = x.x - core.centre.x;
    pose.y[i] = x.y - core.centre.y;
    pose.s[i] = 1;
    pose.a[i] = 1;
  });
  return { spec, pose };
}

const buffers = (m: SceneModel) => [m.nodeTex, m.state, m.hoverFrom, m.edgeEnds, m.edgeStyle, m.edgeState, m.edgeFrom, m.particles, m.particleEnds, m.kind, m.radius];

describe('the scene model', () => {
  it('builds 1,000 nodes and 1,500 edges in 8 ms (median of 20)', () => {
    const { spec, pose } = diveSpec();
    expect(spec.nodes).toHaveLength(1000);
    expect(spec.edges).toHaveLength(1500);
    const ts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      const m = new SceneModel(spec, ease);
      m.snap(pose, 0);
      ts.push(performance.now() - t0);
    }
    expect(ts.sort((a, b) => a - b)[10]).toBeLessThanOrEqual(8);
  });

  it('sizes every buffer exactly', () => {
    const { spec } = diveSpec();
    const m = new SceneModel(spec, ease);
    const n = 1000;
    const e = 1500;
    expect(m.texH).toBe(Math.ceil((n * 4) / NODE_TEX_W));
    expect(m.nodeTex.length).toBe(m.texH * NODE_TEX_W * 4);
    expect(m.state.length).toBe(n);
    expect(m.state.byteLength).toBe(1000);
    expect(m.hoverFrom.length).toBe(2 * n);
    expect(m.edgeEnds.length).toBe(2 * e);
    expect(m.edgeStyle.length).toBe(4 * e);
    expect(m.edgeState.length).toBe(e);
    expect(m.edgeFrom.length).toBe(2 * e);
    expect(m.edgeKindCount[EDGE.related] + m.edgeKindCount[EDGE.cites]).toBe(e);
  });

  it('keeps every buffer on hover, focus, selection and a transition (no reallocation)', () => {
    const p = load('brain-530.json');
    const rest = brainRadial(p, size);
    const scene = brainScene(rest, null);
    const m = new SceneModel(scene.spec, ease);
    const rp = restPose(scene);
    m.snap(rp, 0);
    const before = buffers(m);
    m.setHover(m.index.get(rest.seats[2].id)!, 10);
    m.setHover(m.index.get(rest.nodes.find((x) => x.kind === 'skill')!.id)!, 30);
    m.setHover(-1, 60);
    m.setFlag(FLAG.selected, (i) => i === 5);
    const f = brainFocus({ payload: p, rest, index: 3 });
    const fp = focusPose(scene, f);
    m.transition(fp.pose, 100, { delay: fp.delay, dur: 720, curve: CURVE.ease }, f.turn);
    m.setFlag(FLAG.focus, (i) => scene.dept[i] === 3);
    const after = buffers(m);
    after.forEach((b, k) => expect(b === before[k], `buffer ${k}`).toBe(true));
  });

  it('lights the hover chain and dims the rest; an interrupted hover starts from where it was', () => {
    const p = load('brain-530.json');
    const rest = brainRadial(p, size);
    const scene = brainScene(rest, null);
    const m = new SceneModel(scene.spec, ease);
    m.snap(restPose(scene), 0);
    const skill = rest.nodes.find((x) => x.kind === 'skill')!;
    const si = m.index.get(skill.id)!;
    m.setHover(si, 0);
    const chain = [skill.id, skill.parent!, rest.seats[skill.dept].id, rest.nodes.find((x) => x.kind === 'core')!.id];
    for (const id of chain) expect(m.state[m.index.get(id)!] & FLAG.chain).toBeTruthy();
    expect(m.state[si] & FLAG.hover).toBeTruthy();
    const other = m.index.get(rest.nodes.find((x) => x.kind === 'agent' && x.dept !== skill.dept)!.id)!;
    expect(m.state[other] & FLAG.dim).toBeTruthy();
    // The reads edge of a hovered skill lights.
    const reads = [...Array(m.e).keys()].filter((k) => m.edgeKind[k] === EDGE.reads && m.edgeEnds[k * 2] === si);
    expect(reads.length).toBeGreaterThan(0);
    for (const k of reads) expect(m.edgeState[k] & 1).toBe(1);
    // Halfway through the fade (75 ms of 150), hover off: the other agent starts from ~0.625, not 0.25 or 1.
    m.setHover(-1, 75);
    expect(m.hoverFrom[other * 2] / 255).toBeCloseTo(0.625, 1);
  });

  it('evaluates a transition on the CPU the way the shader does: from at the start, the target at the end', () => {
    const { spec, pose } = diveSpec();
    const m = new SceneModel(spec, ease);
    const start = makePose(m.n);
    m.snap(start, 0);
    const delay = new Float32Array(m.n).fill(100);
    m.transition(pose, 1000, { delay, dur: 560, curve: CURVE.enter });
    const out = new Float32Array(4);
    for (const i of [0, 17, 999]) {
      m.evalNode(i, 1000, out);
      expect(out[0]).toBeCloseTo(0, 4);
      m.evalNode(i, 1000 + 100 + 560, out);
      expect(out[0]).toBeCloseTo(pose.x[i], 3);
      expect(out[1]).toBeCloseTo(pose.y[i], 3);
    }
    expect(m.moving(1600)).toBe(true);
    expect(m.moving(1661)).toBe(false);
  });
});
