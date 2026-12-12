/**
 * Level 2, the department tree (spec/v3/workstreams/B-brain.md §5.2), for the
 * look-dev prototype. The root sits at bottom centre (0.10 stageH above the
 * bottom edge), a 2 px ring in the department colour with its bearing inside.
 * Depth 1: the department's agents as creatures (28 px). Depth 2: skill
 * groups (tracked uppercase, "4 SKILLS" in mono). Depth 3: skills as circles
 * with sentence-case labels. Behind it: the outline watermark, three dashed
 * orbit rings on the root, and the neighbouring departments peeking in at
 * the edges with chevrons. Breadth-first grow: depth d starts at
 * start + 40 d; each edge draws over 120 ms, then its node appears over
 * 120 ms; labels follow their node by 60 ms.
 *
 * World coordinates are CSS px with (0, 0) at the stage centre. P3 builds
 * this on M07's treeLayout (B-16); this is the prototype's own fan layout.
 */
import type { InstrumentColours } from '../tokens';
import { type Builder, DEG, type LineOpts } from './build';
import { bearingLabel, pad3, type Agent, type Department, type FxSkill, type Model } from '../model';
import { skillShapeState, type Pt } from './dial';

export type TreeLayout = {
  W: number;
  H: number;
  dept: Department;
  bearing: number;
  root: Pt;
  radii: [number, number, number];
  agents: (Pt & { agent: Agent; angle: number })[];
  groups: (Pt & { name: string; count: number; angle: number; parent: number })[];
  skills: (Pt & { skill: FxSkill; angle: number; group: number })[];
};

const FAN = 66;

/** A point at `angle` (degrees from straight up, clockwise) and radius from p. */
const polar = (p: Pt, angle: number, r: number): Pt => ({ x: p.x + r * Math.sin(angle * DEG), y: p.y - r * Math.cos(angle * DEG) });

export function layoutTree(model: Model, slot: number, W: number, H: number): TreeLayout {
  const dept = model.depts[slot];
  const bearing = 180 + (slot * 360) / model.depts.length;
  const root = { x: 0, y: 0.4 * H };
  const radii: [number, number, number] = [0.24 * H, 0.45 * H, 0.67 * H];
  // A group whose skills one agent runs hangs off that agent, and groups go in their agents' order, so no edge crosses.
  const ownerOf = (g: string): string | null => {
    const ids = new Set(dept.skills.filter((s) => s.group === g).map((s) => s.agent_id));
    return ids.size === 1 ? ([...ids][0] ?? null) : null;
  };
  const agentIdx = (id: string | null) => (id ? dept.agents.findIndex((a) => a.id === id) : -1);
  const groupNames = (dept.groups ?? [])
    .filter((g) => dept.skills.some((s) => s.group === g))
    .map((g, i) => ({ g, i, a: agentIdx(ownerOf(g)) }))
    .sort((x, y) => (x.a < 0 || y.a < 0 ? x.i - y.i : x.a - y.a || x.i - y.i))
    .map((x) => x.g);
  const ordered = groupNames.flatMap((g) => dept.skills.filter((s) => s.group === g));
  const n = ordered.length;
  const skills = ordered.map((skill, i) => {
    const angle = n === 1 ? 0 : -FAN + (2 * FAN * i) / (n - 1);
    return { ...polar(root, angle, radii[2]), skill, angle, group: groupNames.indexOf(skill.group) };
  });
  const agents = dept.agents.map((agent, i, all) => {
    const angle = all.length === 1 ? 0 : -54 + (108 * i) / (all.length - 1);
    return { ...polar(root, angle, radii[0]), agent, angle };
  });
  const groups = groupNames.map((name, gi) => {
    const mine = skills.filter((s) => s.group === gi);
    const angle = mine.reduce((a, s) => a + s.angle, 0) / Math.max(1, mine.length);
    let parent = Math.max(-1, agentIdx(ownerOf(name)));
    let best = parent >= 0 ? -Infinity : Infinity;
    if (parent < 0) parent = 0;
    agents.forEach((a, ai) => {
      const d = Math.abs(a.angle - angle);
      if (d < best) {
        best = d;
        parent = ai;
      }
    });
    return { ...polar(root, angle, radii[1]), name, count: mine.length, angle, parent };
  });
  return { W, H, dept, bearing, root, radii, agents, groups, skills };
}

export type TreeOpts = {
  colours: InstrumentColours;
  t: number;
  /** When grow starts (ms); depth d starts at start + 40 d. */
  growStart?: number;
  /** Alpha of the L2 surroundings (watermark, orbit rings, neighbours, root, plate). */
  chrome?: number;
  /** Where each depth-1 creature is drawn (the dive moves them from the dial). */
  creatureAt?: (i: number) => Pt & { r: number };
  neighbours?: { prev: Department; next: Department; prevBearing: number; nextBearing: number } | null;
  lockSkillId?: string;
  calm?: boolean;
  /** Draw the "All departments" plate in the scene (the look-dev); a live stage draws it as a DOM control. */
  backPlate?: boolean;
};

const STEP = 40;
const EDGE = 120;
const NODE = 120;

export function drawTree(b: Builder, model: Model, L: TreeLayout, o: TreeOpts): void {
  const c = o.colours;
  const ca = o.chrome ?? 1;
  const start = o.growStart ?? -1e6;
  const t = o.t;
  const edgeO = (d: number): LineOpts => ({ t0: start + STEP * d, dur: EDGE });
  const nodeAt = (d: number) => start + STEP * d + EDGE;
  const W = L.W;
  const H = L.H;

  // Ghost watermark: the name as a 1 px outline at ink-24, centred at 0.45 stageH.
  const size = Math.max(96, Math.min(180, 0.12 * W));
  b.text({
    x: 0,
    y: 0.45 * H - H / 2 + size * 0.36,
    text: L.dept.name.toUpperCase(),
    size,
    font: 'display',
    weight: 500,
    track: 0.04,
    align: 'center',
    colour: '--in-ink-24',
    alpha: ca,
    outline: true,
  });

  // Orbit rings on the root at the band radii, dashed, with 3 px ticks every 10 degrees.
  for (const r of L.radii) {
    b.dashedArc(L.root.x, L.root.y, r, -84, 84, 4, 4, c.ink24, ca);
    for (let a = -80; a <= 80; a += 10) b.tick(L.root.x, L.root.y, a, r, r + 3, c.ink24, ca);
  }

  // The root: a 2 px ring in the department colour, 32 px, the bearing inside; name and counts below.
  b.arc(L.root.x, L.root.y, 16, 0, 360, c.dept[L.dept.slot % 8], 1, 2 * b.dpr, { segPx: 1.5 });
  b.text({ x: L.root.x, y: L.root.y + 3.5, text: bearingLabel(L.bearing), size: 9, align: 'center', colour: '--in-ink-100', alpha: 1 });
  b.text({ x: L.root.x, y: L.root.y + 36, text: L.dept.name.toUpperCase(), size: 11, track: 0.18, align: 'center', colour: '--in-ink-100', alpha: ca });
  b.text({
    x: L.root.x,
    y: L.root.y + 50,
    text: `${pad3(L.dept.skills.length)} SKILLS · ${pad3(L.dept.agents.length)} AGENTS · ${pad3(L.dept.docs.length)} DOCS`,
    size: 8.5,
    track: 0.04,
    align: 'center',
    colour: '--in-ink-56',
    alpha: ca,
  });

  // Depth 1: root to agents.
  for (const a of L.agents) {
    const u = unit(L.root, a);
    b.line(L.root.x + u.x * 18, L.root.y + u.y * 18, a.x - u.x * 18, a.y - u.y * 18, c.ink56, 1, 1, edgeO(1));
  }
  // Depth 2: agents to groups.
  for (const g of L.groups) {
    const a = L.agents[g.parent];
    const u = unit(a, g);
    b.line(a.x + u.x * 18, a.y + u.y * 18, g.x - u.x * 6, g.y - u.y * 6, c.ink56, 1, 1, edgeO(2));
    const at2 = nodeAt(2);
    b.line(g.x - 4, g.y, g.x + 4, g.y, c.ink100, t >= at2 ? Math.min(1, (t - at2) / NODE) : 0);
    b.line(g.x, g.y - 4, g.x, g.y + 4, c.ink100, t >= at2 ? Math.min(1, (t - at2) / NODE) : 0);
    const left = g.angle < -8;
    const right = g.angle > 8;
    const align: CanvasTextAlign = left ? 'right' : right ? 'left' : 'center';
    const dx = left ? -10 : right ? 10 : 0;
    const dy = left || right ? -2 : -12;
    b.text({ x: g.x + dx, y: g.y + dy, text: g.name.toUpperCase(), size: 9, track: 0.18, align, colour: '--in-ink-56', alpha: 1, appear: at2 + 60 });
    b.text({ x: g.x + dx, y: g.y + dy + 12, text: `${g.count} SKILLS`, size: 8, track: 0.06, align, colour: '--in-ink-24', alpha: 1, appear: at2 + 60 });
  }
  // Depth 3: groups to skills.
  for (const s of L.skills) {
    const g = L.groups[s.group];
    const u = unit(g, s);
    b.line(g.x + u.x * 6, g.y + u.y * 6, s.x - u.x * 6, s.y - u.y * 6, c.ink24, 1, 1, edgeO(3));
    const locked = o.lockSkillId === s.skill.id;
    b.shape(s.x, s.y, 9, 'circle', skillShapeState(s.skill.state), c.ink100, 1, s.skill.progress ?? -1, nodeAt(3));
    const ang = s.angle;
    const align: CanvasTextAlign = ang < -20 ? 'right' : ang > 20 ? 'left' : 'center';
    const out = { x: Math.sin(ang * DEG), y: -Math.cos(ang * DEG) };
    if (L.skills.length > 12) {
      // Dense fans read along the radius (a sunburst's labels), so neighbours never collide.
      const right = ang >= 0;
      b.text({ x: s.x + out.x * 10, y: s.y + out.y * 10, text: s.skill.name, size: 10, font: 'display', align: right ? 'left' : 'right', baseline: 'middle', rotate: ((right ? ang - 90 : ang + 90) * Math.PI) / 180, colour: '--in-ink-100', alpha: locked ? 1 : 0.86, appear: nodeAt(3) + 60 });
      continue;
    }
    const lx = s.x + out.x * 12 + (align === 'center' ? 0 : 0);
    const ly = s.y + out.y * 12 + (align === 'center' ? -2 : 3.5);
    b.text({ x: lx, y: ly, text: s.skill.name, size: 10.5, font: 'display', align, colour: locked ? '--in-ink-100' : '--in-ink-100', alpha: locked ? 1 : 0.86, appear: nodeAt(3) + 60 });
  }

  // Depth-1 creatures: visible throughout (no blank frame).
  L.agents.forEach((a, i) => {
    const p = o.creatureAt?.(i) ?? { x: a.x, y: a.y, r: 14 };
    b.creature({
      x: p.x,
      y: p.y,
      r: p.r,
      body: a.agent.colours.body,
      low: a.agent.colours.low,
      seed: a.agent.seed,
      state: a.agent.state,
      progress: a.agent.progress ?? null,
      gaze: [Math.sin(a.angle * DEG) * 0.3, 0.12],
      talkMs: 140,
      slot: L.dept.slot,
    });
  });

  // Neighbours peek in at the edges: roots and creatures at alpha 0.24, clipped 40% off-stage; chevrons and vertical labels.
  if (o.neighbours) {
    const nb = o.neighbours;
    for (const [dept, side, nbBearing] of [
      [nb.prev, -1, nb.prevBearing],
      [nb.next, 1, nb.nextBearing],
    ] as const) {
      const root = { x: side * (W / 2 + 18), y: L.root.y };
      b.arc(root.x, root.y, 16, 0, 360, c.dept[dept.slot % 8], 0.24 * ca, 2 * b.dpr, { segPx: 1.5 });
      dept.agents.forEach((a, i, all) => {
        const angle = -side * (14 + (60 * i) / Math.max(1, all.length - 1));
        const p = polar(root, angle, L.radii[0]);
        b.creature({ x: p.x, y: p.y, r: 14, body: a.colours.body, low: a.colours.low, seed: a.seed, state: a.state, slot: dept.slot, alpha: 0.24 * ca, gaze: [0, 0.1] });
      });
      b.dashedArc(root.x, root.y, L.radii[0], side < 0 ? 0 : -90, side < 0 ? 90 : 0, 4, 4, c.ink24, 0.5 * ca);
      // Chevron, 12 px, at the edge mid-height.
      const cx = side * (W / 2 - 30);
      const cy = 0;
      b.line(cx - side * 3, cy - 6, cx + side * 3, cy, c.ink100, ca, 1);
      b.line(cx + side * 3, cy, cx - side * 3, cy + 6, c.ink100, ca, 1);
      b.text({
        x: cx + side * 2,
        y: cy + (side < 0 ? 22 : -22),
        text: `${dept.name.toUpperCase()} · ${bearingLabel(nbBearing)}`,
        size: 8.5,
        track: 0.18,
        align: side < 0 ? 'left' : 'right',
        colour: '--in-ink-56',
        alpha: ca,
        rotate: side < 0 ? Math.PI / 2 : Math.PI / 2,
      });
    }
  }

  // Back: the "All departments" plate, top left (Esc does the same).
  if (o.backPlate !== false) b.plate(-W / 2 + 48, -H / 2 + 56, [{ text: '‹  ALL DEPARTMENTS', track: 0.14 }], ca);
}

const unit = (a: Pt, b: Pt): Pt => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy) || 1;
  return { x: dx / l, y: dy / l };
};
