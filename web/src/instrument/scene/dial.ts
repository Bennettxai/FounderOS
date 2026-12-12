/**
 * Level 1, the dial (spec/v3/workstreams/B-brain.md §5.1), for the look-dev
 * prototype: geometry relative to R = 0.42 min(W, H), centred at (0, 0).
 * Rings, from the centre out: the core (0.16R) with the Conductor and the
 * live document count, sources (0.26R), the agent orbit (0.40R), the skill
 * orbit (0.56R), the document bands (0.64R to 0.86R), the dial (0.92R to
 * 1.00R) and the labels (1.05R). Overlays: hover crosshair, lock-on, the
 * sweep, pulses. Everything is a stroke, a shape, a creature or mono type.
 */
import type { AgentState } from '../../creatures/rig';
import type { Rgba } from '../../graph/scene/palette';
import { easeInstrument } from '../ease';
import type { InstrumentColours } from '../tokens';
import { at, type Builder, type ShapeState } from './build';
import { binsFor, binStyle, defaultGaze, docPoint, layoutDial, quartiles, type CreatureSlot, type DialLayout, type Pt, type SkillSlot } from '../layout/dial';

export { binsFor, binStyle, defaultGaze, docPoint, layoutDial, quartiles, type CreatureSlot, type DialLayout, type Pt, type SkillSlot };
import { bearingLabel, fmt, pad3, type Agent, type FxDocument, type FxSkill, type Model } from '../model';

/** A read or write pulse (§7.5): between a creature and a document, a band point or the core. */
export type Pulse = { kind: 'read' | 'write'; agentId: string; t0: number; doc?: FxDocument; point?: Pt; toCore?: boolean };
export type Sweep = { bearing: number; passed: number; label: string; alpha?: number };
export type DialOpts = {
  colours: InstrumentColours;
  t: number;
  /** Alpha of the dial's structure (rings, ticks, bands, labels, sources, skills). */
  structure?: number;
  /** Alpha of creatures and skills (L3 holds them at 0.24). */
  creatureAlpha?: number;
  /** Department slot whose creatures stay at full alpha while the rest fade (the dive). */
  keepSlot?: number;
  labels?: boolean;
  crosses?: boolean;
  bands?: boolean;
  calm?: boolean;
  /** The chain (hover or lock-on) at full ink; everything else at 0.24. */
  focus?: { agentId?: string; skillId?: string; slot?: number; dim: number };
  hover?: { x: number; y: number; r: number; t0: number };
  lock?: { x: number; y: number; r: number; t0: number; lines: string[]; flip?: boolean };
  sweep?: Sweep;
  pulses?: Pulse[];
  /** Hide the core (the L3 field draws its own at 0.20R). */
  core?: boolean;
  /** Draw the agent and skill orbit rings (L3 hides them under the field). */
  orbits?: boolean;
  /** A department whose creatures another scene draws (the dive moves them into the tree). */
  skipSlot?: number;
  /** The documents count shown in the core (pages_total). */
  liveCount?: boolean;
  /**
   * The entrance (§7.9), ms since it began: the dial ring draws clockwise from
   * bearing 180 over 600 ms, ticks follow, the sectors' 2 px arcs draw from
   * +300 ms, and the core, sources, creatures and skills appear breadth-first
   * from the core at 40 ms per ring from +600 ms. Settled by 1,200 ms.
   */
  enter?: number;
  /** `numerals`: phones and small windows keep only the bearing and counts (B-25). */
  labelMode?: 'full' | 'numerals';
  /** The count shown in the core, when it differs from the model's (CountUp on knowledge.write, B-20). */
  count?: number;
  /** The snapshot's age under the count, when the brain is a snapshot (§7.5). */
  coreNote?: string;
};

/** The entrance's progress for a ring (0 core .. 4 skills), or 1 when there is no entrance. */
export function enterAlpha(enter: number | undefined, ring: number): number {
  if (enter === undefined) return 1;
  return easeInstrument((enter - 600 - 40 * ring) / 120);
}

const DPR_STROKE = 2; // department strokes: 2 CSS px

/** Ink by name, with alpha. */
function ink(c: InstrumentColours, k: 'ink24' | 'ink56' | 'ink100' | 'signal' | 'alert'): Rgba {
  return c[k];
}

export function skillShapeState(s: FxSkill['state']): ShapeState {
  return s === 'running' ? 'running' : s === 'done' ? 'solid' : s === 'needs_you' ? 'notched' : s === 'disabled' ? 'dashed' : 'hollow';
}

/** The core's text block: the live count and DOCUMENTS (and the ingest line during a sweep). */
function coreText(b: Builder, L: DialLayout, model: Model, o: DialOpts, alpha: number): void {
  const y0 = L.conductor.y + L.conductor.r * 1.9;
  const live = Boolean(o.sweep);
  b.text({ x: 0, y: y0 + 11, text: fmt(o.count ?? model.pagesTotal), size: 13, align: 'center', colour: live ? '--in-signal' : '--in-ink-100', alpha });
  b.text({ x: 1, y: y0 + 22, text: 'DOCUMENTS', size: 7, track: 0.18, align: 'center', colour: '--in-ink-56', alpha });
  if (o.coreNote && !o.sweep) b.text({ x: 0, y: L.coreR + 14, text: o.coreNote, size: 7.5, track: 0.08, align: 'center', colour: '--in-ink-56', alpha });
  if (o.sweep) b.text({ x: 0, y: L.coreR + 14, text: o.sweep.label, size: 7.5, track: 0.04, align: 'center', colour: '--in-signal', alpha });
}

/** The Conductor's ring of department ticks at 1.25r (§6.7): each tick in the colour of the sector it sits in. */
function conductorTicks(b: Builder, L: DialLayout, c: InstrumentColours, alpha: number, scaleR = 1): void {
  const { x, y, r } = L.conductor;
  const rr = r * scaleR;
  const N = L.sectors.length;
  const per = 6;
  for (const sec of L.sectors) {
    for (let j = 0; j < per; j++) {
      const bearing = sec.bearing + (j - (per - 1) / 2) * (360 / N / per);
      b.tick(x, y, bearing, rr * 1.2, rr * 1.2 + 4, c.dept[sec.dept.slot % 8], alpha, DPR_STROKE * b.dpr);
    }
  }
}

export function drawDial(b: Builder, model: Model, L: DialLayout, o: DialOpts): void {
  const c = o.colours;
  const R = L.R;
  const sA = o.structure ?? 1;
  const cA = o.creatureAlpha ?? 1;
  const dim = o.focus?.dim ?? 1;
  const t = o.t;
  const px = b.dpr; // device px per CSS px

  // Registration crosses at the stage corners (Blueprint's mark, Q-B-2).
  if (o.crosses !== false) {
    const ix = L.W / 2 - 28;
    const iy = L.H / 2 - 28;
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ])
      b.cross(sx * ix, sy * iy, 6, ink(c, 'ink24'), sA);
  }

  const structA = sA * dim;
  const enter = o.enter;
  // The entrance: how far round (degrees from bearing 180, clockwise) the ring and the sector arcs have drawn.
  const ringSweep = enter === undefined ? 360 : 360 * easeInstrument(enter / 600);
  const secSweep = enter === undefined ? 1 : easeInstrument((enter - 300) / 300);
  const drawn = (bearing: number) => (((bearing - 180 - L.rotation) % 360) + 360) % 360 <= ringSweep;
  const later = (ring: number) => enterAlpha(enter, ring);

  // The dial ring: outer edge, inner edge, 5 and 45 degree ticks, numerals 8 px outside.
  if (ringSweep > 0) {
    b.arc(0, 0, R, 180 + L.rotation, 180 + L.rotation + ringSweep, ink(c, 'ink56'), structA, 1, { segPx: 2 });
    b.arc(0, 0, 0.92 * R, 180 + L.rotation, 180 + L.rotation + ringSweep, ink(c, 'ink24'), structA, 1, { segPx: 2 });
  }
  for (let d = 0; d < 360; d += 5) {
    const major = d % 45 === 0;
    const bearing = d + L.rotation;
    if (!drawn(bearing)) continue;
    b.tick(0, 0, bearing, R - (major ? 10 : 4), R, ink(c, major ? 'ink56' : 'ink24'), structA);
  }
  // Department sectors: 2 px arcs at 0.96R, hairline separators.
  for (const sec of L.sectors) {
    const focusSec = o.focus?.slot === sec.dept.slot;
    const a = sA * (o.focus ? (focusSec ? 1 : dim) : 1);
    if (secSweep > 0) {
      const b0 = sec.b0 + 1.2;
      const b1 = sec.b1 - 1.2;
      b.arc(0, 0, 0.96 * R, b0, b0 + (b1 - b0) * secSweep, c.dept[sec.dept.slot % 8], a, DPR_STROKE * px, { segPx: 2 });
    }
    if (drawn(sec.b0)) b.tick(0, 0, sec.b0, 0.93 * R, 0.99 * R, ink(c, 'ink56'), structA);
  }

  // Labels at 1.05R: tracked uppercase name, then the mono line; always upright. Numerals at the 45s.
  if (o.labels !== false) {
    const la = secSweep;
    for (let d = 0; d < 360; d += 45) {
      const bearing = d + L.rotation;
      const [x, y] = at(0, 0, bearing, R + 8);
      const s = Math.sin((bearing * Math.PI) / 180);
      const cc = -Math.cos((bearing * Math.PI) / 180);
      b.text({ x: x + s * 6, y: y + cc * 4 + 3, text: bearingLabel(d), size: 8, align: 'center', colour: '--in-ink-56', alpha: structA * la });
    }
    for (const sec of L.sectors) {
      const d = sec.dept;
      const a = sA * la * (o.focus ? (o.focus.slot === d.slot ? 1 : dim) : 1);
      const rr = 1.05 * R + 12;
      const [x, y] = at(0, 0, sec.bearing, rr);
      const s = Math.sin((sec.bearing * Math.PI) / 180);
      const cc = -Math.cos((sec.bearing * Math.PI) / 180);
      const align: CanvasTextAlign = Math.abs(s) < 0.3 ? 'center' : s > 0 ? 'left' : 'right';
      // Stack away from the centre: below the anchor at the bottom, above it at the top.
      const up = cc < -0.3;
      const down = cc > 0.3;
      const yName = up ? y - 12 : down ? y + 10 : y - 2;
      const yLine = yName + 13;
      const docs = d.files_total ?? d.docs.length;
      if (o.labelMode === 'numerals') {
        b.text({
          x: x + s * 4,
          y: yName + 4,
          text: `${bearingLabel(sec.bearing - L.rotation)} · ${pad3(d.skills.length)} · ${pad3(docs)}`,
          size: 8.5,
          track: 0.04,
          align,
          colour: '--in-ink-56',
          alpha: a,
        });
        continue;
      }
      b.text({ x: x + s * 4, y: yName, text: d.name.toUpperCase(), size: 11, track: 0.18, align, colour: '--in-ink-100', alpha: a });
      b.text({
        x: x + s * 4,
        y: yLine,
        text: `${bearingLabel(sec.bearing - L.rotation)} · ${pad3(d.skills.length)} SKILLS · ${pad3(docs)} DOCS`,
        size: 8.5,
        track: 0.04,
        align,
        colour: '--in-ink-56',
        alpha: a,
      });
    }
  }

  // Document bands (L1): 24 radial bins per sector between 0.64R and 0.86R, by age.
  if (o.bands !== false) {
    const all = L.sectors.map((sec) => binsFor(sec.dept.docs, 0.64, 0.86));
    const q = quartiles(all.flat().map((x) => x.count));
    L.sectors.forEach((sec, i) => {
      const half = (360 / L.sectors.length) * 0.42;
      const a = sA * secSweep * (o.focus ? (o.focus.slot === sec.dept.slot ? 1 : dim) : 1);
      for (const bin of all[i]) {
        if (!bin.count) continue;
        const st = binStyle(bin.count, bin.recent, q);
        b.arc(0, 0, bin.frac * R, sec.bearing - half, sec.bearing + half, ink(c, st.ink), a, st.width, { segPx: 3 });
      }
    });
  }

  // Orbit rings: dashed 4 on, 4 off, with a 3 px tick every 15 degrees.
  for (const rr of o.orbits === false ? [] : [0.4, 0.56]) {
    const oa = structA * later(rr < 0.5 ? 2 : 3);
    b.dashedArc(0, 0, rr * R, 0, 360, 4, 4, ink(c, 'ink24'), oa);
    for (let d = 0; d < 360; d += 15) b.tick(0, 0, d + L.rotation, rr * R, rr * R + 3, ink(c, 'ink24'), oa);
  }

  // Sources at 0.26R: hexagons by state.
  model.sources.forEach((s, i) => {
    const p = L.sources[i];
    const st: ShapeState = s.state === 'syncing' ? 'running' : s.state === 'synced' ? 'solid' : s.state === 'needs_reauth' ? 'notched' : s.state === 'not_configured' ? 'dashed' : 'hollow';
    b.shape(p.x, p.y, 9, 'hexagon', st, ink(c, 'ink100'), structA * later(1), s.progress ?? -1);
  });

  // The core ring: 1 px, 72 inner ticks.
  if (o.core !== false) {
    const ka = sA * later(0);
    b.arc(0, 0, L.coreR, 0, 360, ink(c, 'ink56'), ka, 1, { segPx: 1.5 });
    for (let d = 0; d < 360; d += 5) b.tick(0, 0, d + L.rotation, L.coreR - (d % 45 === 0 ? 5 : 3), L.coreR, ink(c, d % 45 === 0 ? 'ink56' : 'ink24'), ka);
    conductorTicks(b, L, c, ka);
    coreText(b, L, model, o, ka);
  }

  // Edges at rest: agent to skill only, 1 px ink-24.
  const creatureById = new Map(L.creatures.map((s) => [s.agent.id, s]));
  for (const s of L.skills) {
    const a = s.skill.agent_id ? creatureById.get(s.skill.agent_id) : undefined;
    if (!a) continue;
    const onChain = o.focus && (o.focus.skillId === s.skill.id || o.focus.agentId === a.agent.id);
    const alpha = sA * cA * later(3) * (o.focus ? (onChain ? 1 : dim) : 1);
    const dx = s.x - a.x;
    const dy = s.y - a.y;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    b.line(a.x + ux * (a.r + 3), a.y + uy * (a.r + 3), s.x - ux * 5.5, s.y - uy * 5.5, onChain ? ink(c, 'ink56') : ink(c, 'ink24'), alpha);
  }
  // Skills: circles, 7 px, state fill.
  for (const s of L.skills) {
    const onChain = o.focus && (o.focus.skillId === s.skill.id || (o.focus.agentId && o.focus.agentId === s.skill.agent_id));
    const alpha = sA * cA * later(3) * (o.focus ? (onChain ? 1 : dim) : 1);
    b.shape(s.x, s.y, 7, 'circle', skillShapeState(s.skill.state), ink(c, 'ink100'), alpha, s.skill.progress ?? -1);
  }
  for (const p of L.plus) {
    const [x, y] = at(0, 0, p.bearing, 0.56 * L.R + 1);
    b.text({ x: x + 2, y: y + 3, text: `+${p.n}`, size: 8, align: 'left', colour: '--in-ink-56', alpha: sA * cA * later(3) * (o.focus ? dim : 1) });
  }

  // Creatures: the department's family colour, state in eyes and ring.
  for (const s of L.creatures) {
    if (o.skipSlot === s.dept.slot) continue;
    const keep = o.keepSlot === s.dept.slot;
    const onChain = o.focus && o.focus.agentId === s.agent.id;
    const alpha = (keep ? 1 : cA * later(2)) * (o.focus && !keep ? (onChain ? 1 : dim) : 1);
    b.creature({
      x: s.x,
      y: s.y,
      r: s.r,
      body: s.agent.colours.body,
      low: s.agent.colours.low,
      seed: s.agent.seed,
      state: s.agent.state,
      progress: s.agent.progress ?? null,
      gaze: defaultGaze(s.bearing),
      talkMs: s.agent.state === 'talking' ? 140 : 0,
      slot: s.dept.slot,
      alpha,
    });
  }
  // The Conductor in the core, looking at the viewer.
  if (o.core !== false) {
    b.creature({
      x: L.conductor.x,
      y: L.conductor.y,
      r: L.conductor.r,
      body: model.conductor.colours.body,
      low: model.conductor.colours.low,
      seed: model.conductor.seed,
      state: model.conductor.state,
      conductor: true,
      slot: 8,
      alpha: sA * later(0),
    });
  }

  if (o.sweep) drawSweep(b, model, L, o);
  if (o.pulses) drawPulses(b, L, o);
  if (o.hover) drawHover(b, o.hover, c, t);
  if (o.lock) drawLock(b, o.lock, c, t, L);
}

/** The sweep (§7.4): one arm in the signal colour from the core ring to the dial, three stepped trailing hairlines, 4 px ticks on what it passed in the last 240 ms. */
export function drawSweep(b: Builder, model: Model, L: DialLayout, o: DialOpts): void {
  const c = o.colours;
  const R = L.R;
  const sw = o.sweep!;
  const sa = sw.alpha ?? 1;
  const trail: [number, Rgba][] = [
    [-4, c.ink56],
    [-8, c.ink24],
    [-12, c.ink24],
  ];
  for (const [d, col] of trail) b.tick(0, 0, sw.bearing + d, L.coreR + 2, 0.92 * R, col, sa);
  b.tick(0, 0, sw.bearing, L.coreR + 2, 0.92 * R, c.signal, sa);
  if (sa < 1) return;
  // 240 ms at one turn per 3,000 ms is 28.8 degrees behind the arm.
  const behind = (x: number) => {
    const d = (((sw.bearing - x) % 360) + 360) % 360;
    return d > 0 && d <= sw.passed;
  };
  for (const s of L.skills) if (behind(s.bearing)) b.tick(0, 0, s.bearing, 0.56 * R + 6, 0.56 * R + 10, c.ink56, 1);
  for (const s of L.creatures) if (behind(s.bearing)) b.tick(0, 0, s.bearing, Math.hypot(s.x, s.y) + s.r + 3, Math.hypot(s.x, s.y) + s.r + 7, c.ink56, 1);
  for (const sec of L.sectors) {
    const half = (360 / L.sectors.length) * 0.42;
    for (let k = 0; k < 9; k++) {
      const bb = sec.bearing - half + (k / 8) * half * 2;
      if (behind(bb)) b.tick(0, 0, bb, 0.86 * R + 3, 0.86 * R + 7, c.ink56, 1);
    }
  }
  void model;
}

/** Read and write pulses (§7.5): a 6 px, 1 px dash in ink-100 travelling the edge in 500 ms. */
export function drawPulses(b: Builder, L: DialLayout, o: DialOpts): void {
  const c = o.colours;
  const byId = new Map(L.creatures.map((s) => [s.agent.id, s]));
  for (const p of o.pulses!) {
    const cr = byId.get(p.agentId);
    if (!cr) continue;
    const doc = p.point ?? (p.doc ? docPoint(L, cr.dept, p.doc) : { x: 0, y: 0 });
    const [from, to] = p.kind === 'read' ? [doc, cr] : [cr, doc];
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const startPad = p.kind === 'read' ? (p.toCore ? L.coreR : 0) : cr.r + 2;
    const endPad = p.kind === 'read' ? cr.r + 2 : p.toCore ? L.coreR : 0;
    if (o.calm) {
      // Calm (§7.1, CR46): no travelling dash; the edge holds at full ink for 600 ms.
      if (o.t - p.t0 < 0 || o.t - p.t0 > 600) continue;
      b.line(from.x + ux * startPad, from.y + uy * startPad, from.x + ux * (len - endPad), from.y + uy * (len - endPad), c.ink100, 1);
      continue;
    }
    const u = (o.t - p.t0) / 500;
    if (u < 0 || u > 1) continue;
    const run = len - startPad - endPad;
    const head = startPad + easeInstrument(u) * run;
    const tail = Math.max(startPad, head - 6);
    // The edge it travels, as a hairline while the pulse is in flight (read edges show only with a pulse or lock-on).
    b.line(from.x + ux * startPad, from.y + uy * startPad, from.x + ux * (len - endPad), from.y + uy * (len - endPad), c.ink24, 1);
    b.line(from.x + ux * tail, from.y + uy * tail, from.x + ux * head, from.y + uy * head, c.ink100, 1);
    if (!p.toCore) {
      // The band point marks where the pulse lands or leaves: a short radial tick.
      const ang = Math.atan2(doc.x, -doc.y) * (180 / Math.PI);
      const rr = Math.hypot(doc.x, doc.y);
      b.tick(0, 0, ang, rr - 3, rr + 3, c.ink100, 1);
    }
  }
}

/** Hover (§7.2): two 1 px hairlines through the node, 2 x (r + 10) long with a 4 px gap, and four 2 px end ticks, ink-56, after a 40 ms intent delay, fading in over 120 ms. */
export function drawHover(b: Builder, h: { x: number; y: number; r: number; t0: number }, c: InstrumentColours, t: number): void {
  const a = easeInstrument((t - h.t0 - 40) / 120);
  if (a <= 0) return;
  const half = h.r + 10;
  const gap = 2;
  const col = c.ink56;
  b.line(h.x - half, h.y, h.x - gap, h.y, col, a);
  b.line(h.x + gap, h.y, h.x + half, h.y, col, a);
  b.line(h.x, h.y - half, h.x, h.y - gap, col, a);
  b.line(h.x, h.y + gap, h.x, h.y + half, col, a);
  b.line(h.x - half, h.y - 2, h.x - half, h.y + 2, col, a, 1);
  b.line(h.x + half, h.y - 2, h.x + half, h.y + 2, col, a, 1);
  b.line(h.x - 2, h.y - half, h.x + 2, h.y - half, col, a, 1);
  b.line(h.x - 2, h.y + half, h.x + 2, h.y + half, col, a, 1);
}

/**
 * Lock-on (§7.3): 0 to 120 ms four corner brackets snap from 1.6x to 1.15x
 * the node's box; 120 to 240 ms the leader draws (16 px at 45 degrees, then
 * horizontal) to an end dot in the signal colour; 240 to 360 ms the plate
 * fades in. The plate flips left when it would leave the stage.
 */
export function drawLock(b: Builder, l: NonNullable<DialOpts['lock']>, c: InstrumentColours, t: number, L: { W: number; H: number }): void {
  const dt = t - l.t0;
  if (dt < 0) return;
  const k = easeInstrument(dt / 120);
  const box = l.r * (1.6 + (1.15 - 1.6) * k) + 3;
  const arm = 6;
  const col = c.ink100;
  for (const [sx, sy] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ]) {
    const cx = l.x + sx * box;
    const cy = l.y + sy * box;
    b.line(cx, cy, cx - sx * arm, cy, col, 1);
    b.line(cx, cy, cx, cy - sy * arm, col, 1);
  }
  if (dt < 120 || !l.lines.length) return;
  const plateW = Math.max(...l.lines.map((s) => b.measure(s, 10, 'mono', 0.08))) + 16;
  const flip = l.flip ?? l.x + box + 11 + 28 + plateW > L.W / 2 - 24;
  const dir = flip ? -1 : 1;
  const x0 = l.x + dir * box;
  const y0 = l.y - box;
  const x1 = x0 + dir * 11.3;
  const y1 = y0 - 11.3;
  const x2 = x1 + dir * 28;
  const u = easeInstrument((dt - 120) / 120);
  const d1 = 16;
  const d2 = 28;
  const along = u * (d1 + d2);
  const ink56 = c.ink56;
  if (along > 0) {
    const f1 = Math.min(1, along / d1);
    b.line(x0, y0, x0 + (x1 - x0) * f1, y0 + (y1 - y0) * f1, ink56, 1);
  }
  if (along > d1) {
    const f2 = Math.min(1, (along - d1) / d2);
    b.line(x1, y1, x1 + (x2 - x1) * f2, y1, ink56, 1);
  }
  if (u >= 1) b.shape(x2, y1, 4, 'circle', 'solid', c.signal, 1);
  if (dt < 240) return;
  const pa = easeInstrument((dt - 240) / 120);
  const lines = l.lines.map((text, i) => ({ text, colour: i === 0 ? '--in-ink-100' : i === 1 && /NEEDS YOU|WORKING|INGEST/.test(text) ? '--in-ink-100' : '--in-ink-56' }));
  const w = plateW;
  const px = flip ? x2 - 4 - w : x2 + 4;
  b.plate(px, y1 - 9, lines, pa);
}

/** The plate's lines for a creature (§7.3): name, state, last run (the newest run of its skills in the fixture). */
export function creaturePlate(a: Agent, model: Model): string[] {
  const label: Record<AgentState, string> = { idle: 'IDLE', asleep: 'ASLEEP', talking: 'TALKING', working: 'WORKING', needs_you: 'NEEDS YOU', error: 'ERROR', done: 'DONE', disabled: 'DISABLED' };
  const st = a.state === 'working' && a.progress != null ? `WORKING · ${Math.round(a.progress * 100)}%` : label[a.state];
  const runs = model.depts.flatMap((d) => d.skills).filter((s) => s.agent_id === a.id && s.runs > 0);
  if (!runs.length) return [a.name, st, 'NO RUNS YET'];
  const last = Math.max(...runs.map((s) => Date.parse(s.last_run_at)));
  const days = Math.floor((Date.parse(model.fx.now) - last) / 86_400_000);
  return [a.name, st, days <= 0 ? 'LAST RUN TODAY' : `LAST RUN ${days}D AGO`];
}
