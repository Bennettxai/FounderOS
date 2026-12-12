/**
 * The look-dev sheet's frames (spec/v3/workstreams/B-brain.md §9). Each
 * frame is a pure function of the data and a time: it returns the views to
 * draw (a camera on a scene in a rectangle of the 1440 x 900 stage) and the
 * screen-space chrome (captions, panel rules). Deterministic: no clock, no
 * randomness; the same (frame, time) always draws the same pixels.
 */
import { AGENT_STATES, LOD, RIG, type AgentState } from '../../creatures/rig';
import { easeInstrument } from '../ease';
import { IN_DEPT_ALIASES, IN_DEPT_TOKENS, instrumentDeptToken, type InstrumentColours } from '../tokens';
import { linearToOklch, srgbToLinear } from '../../creatures/palette';
import { at, Builder, Scene, SHAPE_STATES, SHAPE_TYPES, type ShapeState, type ShapeType } from '../scene/build';
import { creaturePlate, defaultGaze, docPoint, drawDial, drawHover, drawLock, layoutDial, type DialLayout, type DialOpts, type Pulse } from '../scene/dial';
import { bearingLabel, pad3, type K6Event, type Model } from '../model';
import { capCopy, drawField } from '../scene/field';
import { drawTree, layoutTree } from '../scene/tree';
import type { View } from '../gl/renderer';

export type FrameCtx = {
  W: number;
  H: number;
  dpr: number;
  colours: InstrumentColours;
  model530: Model;
  model1000: Model;
  modelDocs: Model;
  ingest: K6Event[];
  measure: Builder['measure'];
};

export type FrameOut = {
  views: View[];
  /** A DOM overlay the page draws (the skill card uses the kit). */
  dom?: { kind: 'skill-card'; skillId: string };
};

export type FrameSpec = { id: string; title: string; render: (ctx: FrameCtx, t: number) => FrameOut; defaultT: number; clip?: { from: number; to: number } };

type Rect = { x: number; y: number; w: number; h: number };
const full = (ctx: FrameCtx): Rect => ({ x: 0, y: 0, w: ctx.W, h: ctx.H });
const screenCam = (r: Rect) => ({ scale: 1, cx: r.x + r.w / 2, cy: r.y + r.h / 2 });

/** A scene and its builder. */
function scene(ctx: FrameCtx): { s: Scene; b: Builder } {
  const s = new Scene();
  return { s, b: new Builder(s, ctx.dpr, ctx.measure) };
}

/** The frame chrome: the caption top left, the source line top right, panel rules and captions. Screen coordinates. */
function chrome(ctx: FrameCtx, num: string, title: string, right: string, extra?: (b: Builder) => void): View {
  const { s, b } = scene(ctx);
  b.text({ x: 48, y: 33, text: `${num}  ${title}`, size: 9, track: 0.18, colour: '--in-ink-56', alpha: 1, space: 'screen' });
  b.text({ x: ctx.W - 48, y: 33, text: right, size: 9, track: 0.08, align: 'right', colour: '--in-ink-24', alpha: 1, space: 'screen' });
  extra?.(b);
  return { rect: full(ctx), camera: screenCam(full(ctx)), scene: s };
}

/** Panel captions and the 1 px rules between panels. */
function panels(b: Builder, ctx: FrameCtx, cells: { r: Rect; title: string; sub?: string; bottom?: boolean }[]): void {
  const c = ctx.colours;
  for (const { r: rr, title, sub, bottom } of cells) {
    const r = rr;
    const ty = bottom ? r.y + r.h - 44 : r.y + 26;
    const tw = Math.max(ctx.measure(title, 9, 'mono', 0.18), sub ? ctx.measure(sub, 8.5, 'mono', 0.04) : 0);
    b.text({ kind: 'backdrop', x: r.x + 16, y: ty - 14, w: tw + 16, h: sub ? 34 : 20, text: '', size: 0, colour: '--in-ground', alpha: 0.92, space: 'screen' });
    b.text({ x: r.x + 24, y: ty, text: title, size: 9, track: 0.18, colour: '--in-ink-100', alpha: 1, space: 'screen' });
    if (sub) b.text({ x: r.x + 24, y: ty + 14, text: sub, size: 8.5, track: 0.04, colour: '--in-ink-56', alpha: 1, space: 'screen' });
    // Corner ticks for each panel: a quiet frame, not a box.
    for (const [x, y, sx, sy] of [
      [r.x + 8, r.y + 8, 1, 1],
      [r.x + r.w - 8, r.y + 8, -1, 1],
      [r.x + r.w - 8, r.y + r.h - 8, -1, -1],
      [r.x + 8, r.y + r.h - 8, 1, -1],
    ]) {
      b.line(x, y, x + sx * 8, y, c.ink24, 1);
      b.line(x, y, x, y + sy * 8, c.ink24, 1);
    }
  }
}

/** One dial scene. */
function dialScene(ctx: FrameCtx, model: Model, t: number, opts: Partial<DialOpts> = {}, L?: DialLayout): { s: Scene; L: DialLayout } {
  const { s, b } = scene(ctx);
  const lay = L ?? layoutDial(model, ctx.W, ctx.H, opts.focus ? 0 : 0);
  drawDial(b, model, lay, { colours: ctx.colours, t, ...opts });
  return { s, L: lay };
}

const SOURCE = (m: Model) => `${m.depts.length} DEPARTMENTS · ${m.fx.meta.creatures} CREATURES · ${m.fx.meta.nodes} NODES · ${m.fx.fixture.toUpperCase()}`;

/** The department families in use (Q-B-15): token, the kit token it aliases, hue, and the closest pair. */
function families(ctx: FrameCtx, m: Model) {
  const rows = m.depts.map((d) => {
    const token = instrumentDeptToken(d.slot, d.colour_token);
    const alias = IN_DEPT_ALIASES[IN_DEPT_TOKENS.indexOf(token as (typeof IN_DEPT_TOKENS)[number])];
    const c = ctx.colours.dept[d.slot];
    const hue = linearToOklch(srgbToLinear([c[0], c[1], c[2]])).h;
    return { dept: d, token, alias, hue };
  });
  let min = 360;
  let pair = '';
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) {
      const d = Math.abs(rows[i].hue - rows[j].hue);
      const g = Math.min(d, 360 - d);
      if (g < min) {
        min = g;
        pair = `${rows[i].dept.name.toUpperCase()} / ${rows[j].dept.name.toUpperCase()}`;
      }
    }
  return { rows, min, pair };
}

/** A compact family legend (screen coordinates): a 2 px stroke, the department, its token and hue. */
function familyLegend(b: Builder, ctx: FrameCtx, m: Model, x: number, y: number): void {
  const f = families(ctx, m);
  b.text({ x, y, text: 'DEPARTMENT FAMILIES · Q-B-15', size: 7.5, track: 0.18, colour: '--in-ink-56', alpha: 1, space: 'screen' });
  f.rows.forEach((r, i) => {
    const yy = y + 15 + i * 12;
    b.line(x, yy - 3, x + 12, yy - 3, ctx.colours.dept[r.dept.slot], 1, 2 * ctx.dpr, { screen: true });
    b.text({
      x: x + 20,
      y: yy,
      text: `${r.dept.name.toUpperCase().padEnd(15)}${r.token} → ${r.alias.padEnd(11)}${String(Math.round(r.hue)).padStart(3, '0')}°`,
      size: 7.5,
      track: 0.02,
      colour: '--in-ink-56',
      alpha: 1,
      space: 'screen',
    });
  });
  b.text({ x, y: y + 15 + 8 * 12 + 4, text: `CLOSEST PAIR ${Math.round(f.min)}° · ${f.pair}`, size: 7.5, track: 0.1, colour: '--in-ink-100', alpha: 1, space: 'screen' });
}

// ---------------------------------------------------------------- 01 the dial at rest

const f01: FrameSpec = {
  id: '01-dial',
  title: 'The dial at rest',
  defaultT: 4000,
  render(ctx, t) {
    const { s } = dialScene(ctx, ctx.model530, t);
    return {
      views: [
        { rect: full(ctx), camera: { scale: 1, cx: 0, cy: 0 }, scene: s },
        chrome(ctx, '01', 'THE DIAL AT REST', SOURCE(ctx.model530), (b) => familyLegend(b, ctx, ctx.model530, 48, ctx.H - 150)),
      ],
    };
  },
};

// ---------------------------------------------------------------- 02 node shapes

const SHAPE_ROWS: { type: ShapeType; label: string; size: number }[] = [
  { type: 'circle', label: 'CIRCLE · SKILL', size: 7 },
  { type: 'diamond', label: 'DIAMOND · AGENT BELOW 3 PX', size: 6 },
  { type: 'square', label: 'SQUARE · DOCUMENT', size: 5 },
  { type: 'hexagon', label: 'HEXAGON · SOURCE', size: 9 },
];
const SHAPE_COLS: { state: ShapeState; label: string; sub: string }[] = [
  { state: 'hollow', label: 'HOLLOW', sub: 'IDLE' },
  { state: 'running', label: 'SWEEPING ARC', sub: 'RUNNING · 63%' },
  { state: 'solid', label: 'SOLID', sub: 'DONE' },
  { state: 'notched', label: 'NOTCHED', sub: 'NEEDS YOU' },
  { state: 'dashed', label: 'DASHED', sub: 'DISABLED' },
];

const f02: FrameSpec = {
  id: '02-shapes',
  title: 'Node shapes',
  defaultT: 4000,
  render(ctx, t) {
    const c = ctx.colours;
    const views: View[] = [];
    const left: Rect = { x: 0, y: 56, w: 560, h: ctx.H - 56 };
    const right: Rect = { x: 560, y: 56, w: ctx.W - 560, h: ctx.H - 56 };
    const grid = (r: Rect, scale: number, colW: number, rowH: number, x0: number, y0: number, labels: boolean) => {
      const { s, b } = scene(ctx);
      SHAPE_ROWS.forEach((row, ri) => {
        const y = r.y + y0 + ri * rowH;
        if (labels) b.text({ x: r.x + 24, y: y + 4, text: row.label, size: 8.5, track: 0.14, colour: '--in-ink-56', alpha: 1 });
        if (labels) b.text({ x: r.x + 24, y: y + 17, text: `${row.size} PX AT REST`, size: 8, track: 0.06, colour: '--in-ink-24', alpha: 1 });
        SHAPE_COLS.forEach((col, ci) => {
          const x = r.x + x0 + ci * colW;
          b.shape(x, y, row.size, row.type, col.state, c.ink100, 1, col.state === 'running' ? 0.63 : -1);
        });
      });
      SHAPE_COLS.forEach((col, ci) => {
        const x = r.x + x0 + ci * colW;
        b.text({ x, y: r.y + y0 - 46, text: col.label, size: 8, track: 0.14, align: 'center', colour: '--in-ink-100', alpha: 1 });
        b.text({ x, y: r.y + y0 - 33, text: col.sub, size: 7.5, track: 0.08, align: 'center', colour: col.state === 'notched' ? '--in-signal' : '--in-ink-56', alpha: 1 });
      });
      return { rect: r, camera: screenCam(r), scene: s, nodeScale: scale, time: t } as View;
    };
    views.push(grid({ x: 0, y: 56, w: 560, h: ctx.H - 56 }, 1, 66, 150, 250, 170, true));
    views.push(grid({ x: 560, y: 56, w: ctx.W - 560, h: ctx.H - 56 }, 3, 150, 150, 120, 170, false));
    views.push(
      chrome(ctx, '02', 'NODE SHAPES · SHAPE IS TYPE, FILL IS STATE', '4 SHAPES × 5 STATES · 1 DEVICE PX STROKES', (b) =>
        panels(b, ctx, [
          { r: { ...left, y: 56 }, title: '1×', sub: 'As drawn at rest on the dial' },
          { r: { ...right, y: 56 }, title: '3×', sub: 'The same shapes at three times the size; strokes stay 1 device px' },
        ]),
      ),
    );
    return { views };
  },
};

// ---------------------------------------------------------------- 03 lock-on and hover

/** A creature on the dial to lock on: Sales, at 6 o'clock, working where possible. */
function lockTarget(L: DialLayout) {
  const sales = L.creatures.filter((s) => s.dept.slot === 0);
  return sales.find((s) => s.agent.state === 'working') ?? sales[0];
}

const f03: FrameSpec = {
  id: '03-lock-on',
  title: 'Lock-on and hover',
  defaultT: 4000,
  render(ctx, t) {
    const m = ctx.model530;
    const L = layoutDial(m, ctx.W, ctx.H, 0);
    const target = lockTarget(L);
    const lines = creaturePlate(target.agent, m);
    const cw = ctx.W / 3;
    const ch = (ctx.H - 56) / 2;
    const cell = (i: number): Rect => ({ x: (i % 3) * cw, y: 56 + Math.floor(i / 3) * ch, w: cw, h: ch });
    const views: View[] = [];
    const steps = [0, 60, 120, 240, 360];
    const cam = { scale: 2, cx: target.x + 62, cy: target.y - 14 };
    steps.forEach((dt, i) => {
      const lockT0 = t - dt;
      const { s } = dialScene(ctx, m, t, { lock: { x: target.x, y: target.y, r: target.r, t0: lockT0, lines } }, L);
      views.push({ rect: cell(i), camera: cam, scene: s, magnify: true });
    });
    // Hover: the crosshair on a skill, its chain at full ink, everything else at 0.24.
    const skill = L.skills.find((s) => s.dept.slot === 0 && s.skill.agent_id === target.agent.id) ?? L.skills[0];
    const { s: hs } = dialScene(
      ctx,
      m,
      t,
      { focus: { skillId: skill.skill.id, agentId: skill.skill.agent_id ?? undefined, slot: 0, dim: 0.24 }, hover: { x: skill.x, y: skill.y, r: 3.5, t0: t - 200 } },
      L,
    );
    views.push({ rect: cell(5), camera: { scale: 2, cx: skill.x, cy: skill.y - 6 }, scene: hs, magnify: true });
    views.push(
      chrome(ctx, '03', 'LOCK-ON AND THE HOVER CROSSHAIR', `${target.agent.name.toUpperCase()} · ${m.depts[0].name.toUpperCase()} · 2.4× CROP OF THE DIAL`, (b) =>
        panels(b, ctx, [
          { r: cell(0), title: 'LOCK-ON · 0 MS', sub: 'Brackets at 1.6× the node box' },
          { r: cell(1), title: 'LOCK-ON · 60 MS', sub: 'Snapping in on the one curve' },
          { r: cell(2), title: 'LOCK-ON · 120 MS', sub: 'Brackets settle at 1.15×' },
          { r: cell(3), title: 'LOCK-ON · 240 MS', sub: 'Leader drawn, signal end dot' },
          { r: cell(4), title: 'LOCK-ON · 360 MS', sub: 'Plate in: name, state, last run' },
          { r: cell(5), title: 'HOVER · CROSSHAIR', sub: 'Chain at full ink, the rest at 0.24' },
        ]),
      ),
    );
    return { views };
  },
};

// ---------------------------------------------------------------- 04 the sweep

/** The sweep at ms after ingest.started, from the k6-ingest fixture. */
function sweepAt(ctx: FrameCtx, ms: number) {
  const t0 = Date.parse(ctx.ingest[0].at);
  let done = 0;
  let total = ctx.ingest[0].total ?? 0;
  let source = ctx.ingest[0].source ?? '';
  for (const e of ctx.ingest) {
    if (Date.parse(e.at) - t0 > ms) break;
    if (e.type.startsWith('ingest.')) {
      done = e.done ?? done;
      total = e.total ?? total;
      source = e.source ?? source;
    }
  }
  return { bearing: (ms / 3000) * 360, passed: 28.8, label: `INGEST ${pad3(done)} / ${pad3(total)} · ${source.toUpperCase()}`, done, total };
}

const f04: FrameSpec = {
  id: '04-sweep',
  title: 'The sweep',
  defaultT: 4000,
  render(ctx, t) {
    const m = ctx.model530;
    const big: Rect = { x: 0, y: 0, w: 900, h: ctx.H };
    const a: Rect = { x: 900, y: 56, w: ctx.W - 900, h: (ctx.H - 56) / 2 };
    const b2: Rect = { x: 900, y: 56 + (ctx.H - 56) / 2, w: ctx.W - 900, h: (ctx.H - 56) / 2 };
    const views: View[] = [];
    const sw = [0, 1000, 2000].map((ms) => sweepAt(ctx, ms));
    const mk = (i: number) => dialScene(ctx, m, t, { sweep: sw[i], labels: i === 2, crosses: false }).s;
    views.push({ rect: big, camera: { scale: 0.9, cx: 0, cy: 6 }, scene: mk(2) });
    views.push({ rect: a, camera: { scale: 0.46, cx: 0, cy: -14 }, scene: mk(0) });
    views.push({ rect: b2, camera: { scale: 0.46, cx: 0, cy: -14 }, scene: mk(1) });
    views.push(
      chrome(ctx, '04', 'THE SWEEP · LIVE INGEST ONLY', 'K6-INGEST.NDJSON · 120 UPLOADS · ONE TURN PER 3,000 MS', (b) =>
        panels(b, ctx, [
          { r: { x: 0, y: 56, w: 900, h: ctx.H - 56 }, title: '2,000 MS', sub: `${sw[2].label} · arm at ${bearingLabel(sw[2].bearing)}` },
          { r: a, title: '0 MS', sub: 'ingest.started: the arm appears at 000' },
          { r: b2, title: '1,000 MS', sub: `${sw[1].label} · arm at ${bearingLabel(sw[1].bearing)}` },
        ]),
      ),
    );
    return { views };
  },
};

// ---------------------------------------------------------------- 05 the dive (rotate, dive, grow)

const DIVE_SLOT = 3; // Marketing, at 315: turns 135 degrees the short way to 6 o'clock.

/** The L1 to L2 dive at t ms after the click (§7.6). Returns views for a stage rect. */
function diveViews(ctx: FrameCtx, t: number, rect: Rect, scaleAll: number): View[] {
  const m = ctx.model530;
  const W = ctx.W;
  const H = ctx.H;
  const N = m.depts.length;
  const from = 180 + DIVE_SLOT * (360 / N);
  let turn = 180 - from;
  turn = ((turn + 540) % 360) - 180;
  const rot = turn * easeInstrument(t / 900);
  const dv = easeInstrument((t - 600) / 600);
  const fade = easeInstrument((t - 900) / 300);
  const L = layoutDial(m, W, H, rot);
  const sec = L.sectors[DIVE_SLOT];
  const s = 1 + 1.5 * dv;
  const camY = 112 * dv;
  // The dial, rotating and diving, then fading; the clicked department's creatures move into the tree.
  const dial = scene(ctx);
  const lockT0 = 0;
  const box = (() => {
    const cs = L.creatures.filter((c) => c.dept.slot === DIVE_SLOT);
    const xs = cs.map((c) => c.x);
    const ys = cs.map((c) => c.y);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2, r: Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + 8 };
  })();
  drawDial(dial.b, m, L, {
    colours: ctx.colours,
    t,
    structure: 1 - fade,
    creatureAlpha: 1 - fade,
    skipSlot: DIVE_SLOT,
    lock: t < 900 ? { x: box.x, y: box.y, r: box.r, t0: lockT0, lines: [] } : undefined,
  });
  void sec;
  const T = layoutTree(m, DIVE_SLOT, W, H);
  const tree = scene(ctx);
  const byId = new Map(L.creatures.map((c) => [c.agent.id, c]));
  const prev = m.depts[(DIVE_SLOT + N - 1) % N];
  const next = m.depts[(DIVE_SLOT + 1) % N];
  drawTree(tree.b, m, T, {
    colours: ctx.colours,
    t,
    growStart: 1020,
    chrome: fade,
    neighbours: { prev, next, prevBearing: 180 + prev.slot * 45, nextBearing: 180 + next.slot * 45 },
    creatureAt: (i) => {
      const a = T.agents[i];
      const d = byId.get(a.agent.id)!;
      const sx = (d.x - 0) * s;
      const sy = (d.y - camY) * s;
      return { x: sx + (a.x - sx) * dv, y: sy + (a.y - sy) * dv, r: d.r * s + (14 - d.r * s) * dv };
    },
  });
  const k = rect.w / W;
  return [
    { rect, camera: { scale: s * k * scaleAll, cx: 0, cy: camY }, scene: dial.s },
    { rect, camera: { scale: k * scaleAll, cx: 0, cy: 0 }, scene: tree.s },
  ];
}

const f05: FrameSpec = {
  id: '05-dive',
  title: 'Rotate, dive and grow',
  defaultT: 0,
  render(ctx) {
    const hw = ctx.W / 2;
    const hh = (ctx.H - 56) / 2;
    const cells: { r: Rect; t: number; title: string; sub: string }[] = [
      { r: { x: 0, y: 56, w: hw, h: hh }, t: 60, title: 'CLICK · 60 MS', sub: 'Lock-on brackets on the sector' },
      { r: { x: hw, y: 56, w: hw, h: hh }, t: 450, title: 'ROTATION · 450 MS', sub: 'Turning 135° the short way to 6 o’clock' },
      { r: { x: 0, y: 56 + hh, w: hw, h: hh }, t: 900, title: 'DIVE · 900 MS', sub: 'Camera dives to the root; the dial fades' },
      { r: { x: hw, y: 56 + hh, w: hw, h: hh }, t: 1100, title: 'GROW · 1,100 MS', sub: 'Breadth-first, 40 ms per depth, edges first' },
    ];
    const views: View[] = cells.flatMap((c) => diveViews(ctx, c.t, c.r, 1).map((v) => ({ ...v, time: c.t, magnify: true })));
    views.push(
      chrome(ctx, '05', 'MID-DIVE · L1 TO L2', 'MARKETING · 315 → 180 · NO BLANK FRAME', (b) =>
        panels(
          b,
          ctx,
          cells.map((c) => ({ r: c.r, title: c.title, sub: c.sub, bottom: true })),
        ),
      ),
    );
    return { views };
  },
};

/** Frame 5 full stage, for the 60 fps clip. */
const f05f: FrameSpec = {
  id: '05f-dive-clip',
  title: 'Rotate, dive and grow (clip)',
  defaultT: 1100,
  clip: { from: 0, to: 1600 },
  render(ctx, t) {
    const views = diveViews(ctx, t, full(ctx), 1);
    views.push(chrome(ctx, '05', 'ROTATE · DIVE · GROW', `T ${String(Math.round(t)).padStart(4, '0')} MS · MARKETING · 315 → 180`));
    return { views };
  },
};

// ---------------------------------------------------------------- 06 L2 settled, and the skill card

function l2Views(ctx: FrameCtx, t: number, lockSkillId?: string): View[] {
  const m = ctx.model530;
  const N = m.depts.length;
  const T = layoutTree(m, DIVE_SLOT, ctx.W, ctx.H);
  const { s, b } = scene(ctx);
  const prev = m.depts[(DIVE_SLOT + N - 1) % N];
  const next = m.depts[(DIVE_SLOT + 1) % N];
  drawTree(b, m, T, { colours: ctx.colours, t, neighbours: { prev, next, prevBearing: 180 + prev.slot * 45, nextBearing: 180 + next.slot * 45 }, lockSkillId });
  if (lockSkillId) {
    // The card covers the stage's left edge: hide any label it would cut, so no word is clipped at its edge.
    const card = { x0: 16 - ctx.W / 2 - 12, x1: 16 + 360 - ctx.W / 2 + 12, y0: 120 - ctx.H / 2 - 12, y1: 120 + 400 - ctx.H / 2 + 12 };
    s.texts = s.texts.filter((it) => {
      if (it.space === 'screen' || it.kind === 'plate' || it.outline) return true;
      const w = ctx.measure(it.text, it.size, it.font ?? 'mono', it.track ?? 0);
      const left = it.align === 'right' ? it.x - w : it.align === 'center' ? it.x - w / 2 : it.x;
      return left + w < card.x0 || left > card.x1 || it.y < card.y0 || it.y - it.size > card.y1;
    });
    const sk = T.skills.find((x) => x.skill.id === lockSkillId)!;
    drawLock(b, { x: sk.x, y: sk.y, r: 4.5, t0: t - 400, lines: [], flip: false }, ctx.colours, t, { W: ctx.W, H: ctx.H });
  }
  return [{ rect: full(ctx), camera: { scale: 1, cx: 0, cy: 0 }, scene: s }];
}

const f06a: FrameSpec = {
  id: '06a-l2',
  title: 'L2 settled',
  defaultT: 4000,
  render(ctx, t) {
    return { views: [...l2Views(ctx, t), chrome(ctx, '06', 'L2 · THE DEPARTMENT TREE, SETTLED', 'WATERMARK · ORBIT RINGS · NEIGHBOURS · ← → ROTATE')] };
  },
};

const f06b: FrameSpec = {
  id: '06b-l2-card',
  title: 'L2 with the skill card',
  defaultT: 4000,
  render(ctx, t) {
    const m = ctx.model530;
    const T = layoutTree(m, DIVE_SLOT, ctx.W, ctx.H);
    const pick = T.skills.find((s) => s.skill.runs > 20 && s.angle > -10) ?? T.skills[Math.floor(T.skills.length / 2)];
    return {
      views: [...l2Views(ctx, t, pick.skill.id), chrome(ctx, '06', 'L2 · THE SKILL CARD OPEN', 'KIT CARD, BADGES AND BUTTON · START HANDS OFF TO CHAT')],
      dom: { kind: 'skill-card', skillId: pick.skill.id },
    };
  },
};

// ---------------------------------------------------------------- 07 L3: bands, the cap, zoom

function l3Scene(ctx: FrameCtx, t: number, zoom: number, screenScale: number, view: { x0: number; y0: number; x1: number; y1: number }) {
  const m = ctx.modelDocs;
  const L = layoutDial(m, ctx.W, ctx.H, 0);
  const { s, b } = scene(ctx);
  drawDial(b, m, L, { colours: ctx.colours, t, bands: false, orbits: false, creatureAlpha: 0.24, core: false, crosses: false });
  const res = drawField(b, m, L, { colours: ctx.colours, zoom, screenScale, view });
  // The core ring scaled to 0.20R is the field's inner edge; the Conductor stays in it, over the true count.
  const c = ctx.colours;
  b.arc(0, 0, 0.2 * L.R, 0, 360, c.ink56, 1, 1, { segPx: 1.5 });
  const cy = 4;
  for (const sec of L.sectors) for (let j = 0; j < 6; j++) b.tick(0, cy, sec.bearing + (j - 2.5) * 7.5, 31, 35, c.dept[sec.dept.slot], 1, 2 * ctx.dpr);
  b.creature({ x: 0, y: cy, r: 26, body: m.conductor.colours.body, low: m.conductor.colours.low, seed: m.conductor.seed, state: m.conductor.state, conductor: true, slot: 8 });
  b.text({ x: 0, y: cy + 58, text: m.pagesTotal.toLocaleString('en-US'), size: 11, align: 'center', colour: '--in-ink-100', alpha: 1 });
  return { s, L, res };
}

const f07: FrameSpec = {
  id: '07-l3',
  title: 'L3 · the document field',
  defaultT: 4000,
  render(ctx, t) {
    const m = ctx.modelDocs;
    const left: Rect = { x: 0, y: 56, w: 920, h: ctx.H - 56 };
    const right: Rect = { x: 920, y: 56, w: ctx.W - 920, h: ctx.H - 56 };
    const sc = 0.68;
    const a = l3Scene(ctx, t, 1, sc, { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 });
    // Zoomed 4x on Tech's newest documents (top of the dial), squares resolved.
    const zs = sc * 4;
    const zc = { x: 0, y: -0.7 * a.L.R };
    const half = { w: right.w / 2 / zs, h: right.h / 2 / zs };
    const z = l3Scene(ctx, t, 4, zs, { x0: zc.x - half.w, y0: zc.y - half.h, x1: zc.x + half.w, y1: zc.y + half.h });
    const views: View[] = [
      { rect: left, camera: { scale: sc, cx: 0, cy: 10 }, scene: a.s },
      { rect: right, camera: { scale: zs, cx: zc.x, cy: zc.y }, scene: z.s },
    ];
    views.push(
      chrome(ctx, '07', 'L3 · DOCUMENTS ON THE DIAL · RADIUS IS AGE', `DOCS-8169 · ${z.res.squares} SQUARES IN VIEW · CAP ${m.fx.meta.docs_cap}`, (b) => {
        panels(b, ctx, [
          { r: left, title: 'BANDS · 1×', sub: 'Newer further out · 24 bins per sector by age · stroke by count, ink by 7-day share' },
          { r: right, title: 'ZOOM 4× · TECH', sub: 'Bins resolve to squares at 4 px per document' },
        ]);
        b.plate(left.x + 24, left.y + left.h - 48, [{ text: capCopy(m, false), track: 0.04, colour: '--in-ink-100' }], 1, undefined, 'screen');
        b.plate(right.x + 24, right.y + right.h - 48, [{ text: `${z.res.squares} of the 1,000 most linked in view`, track: 0.04, colour: '--in-ink-56' }], 1, undefined, 'screen');
      }),
    );
    return { views };
  },
};

// ---------------------------------------------------------------- 08 creatures: 8 states x 8 families

const STATE_NOTES: Record<AgentState, string> = {
  idle: '^ ^ · HOLLOW 24',
  asleep: '◡ ◡ · HOLLOW 24',
  talking: '^ ^ HOP · ECHO',
  working: '— — · ARC',
  needs_you: '• • · NOTCH',
  error: '> < · ALERT',
  done: '^ ^ DEEP · SOLID',
  disabled: '— — · DASHED',
};

const f08: FrameSpec = {
  id: '08-creatures',
  title: 'Creatures · 8 states × 8 families',
  defaultT: 4000,
  render(ctx, t) {
    const m = ctx.model530;
    const fams = families(ctx, m);
    const { s, b } = scene(ctx);
    const x0 = 300;
    const colW = (ctx.W - x0 - 40) / 8;
    const y0 = 150;
    const rowH = 92;
    AGENT_STATES.forEach((st, ci) => {
      const x = x0 + colW * (ci + 0.5);
      b.text({
        x,
        y: 104,
        text: RIG[st].label.toUpperCase(),
        size: 9,
        track: 0.18,
        align: 'center',
        colour: st === 'needs_you' ? '--in-signal' : st === 'error' ? '--in-ink-100' : '--in-ink-100',
        alpha: 1,
      });
      b.text({ x, y: 118, text: STATE_NOTES[st], size: 7.5, track: 0.06, align: 'center', colour: '--in-ink-56', alpha: 1 });
    });
    m.depts.forEach((d, ri) => {
      const y = y0 + rowH * ri + 26;
      const a = d.agents[0];
      b.text({ x: 48, y: y - 2, text: d.name.toUpperCase(), size: 9, track: 0.18, colour: '--in-ink-100', alpha: 1 });
      const fam = fams.rows[ri];
      b.text({ x: 48, y: y + 12, text: `${fam.token} → ${fam.alias}`, size: 8, track: 0.02, colour: '--in-ink-56', alpha: 1 });
      b.text({ x: 48, y: y + 24, text: `HUE ${String(Math.round(fam.hue)).padStart(3, '0')}°`, size: 7.5, track: 0.1, colour: '--in-ink-24', alpha: 1 });
      b.line(232, y - 6, 252, y - 6, ctx.colours.dept[d.slot], 1, 2 * ctx.dpr);
      AGENT_STATES.forEach((st, ci) => {
        b.creature({
          x: x0 + colW * (ci + 0.5),
          y: y - 10,
          r: 32,
          body: a.colours.body,
          low: a.colours.low,
          seed: a.seed,
          state: st,
          progress: st === 'working' ? 0.63 : null,
          talkMs: 140,
          slot: d.slot,
          gaze: [0.18, 0.08],
          stateT0: -10_000,
          morphT0: -10_000,
        });
      });
    });
    return {
      views: [
        { rect: full(ctx), camera: screenCam(full(ctx)), scene: s, time: t },
        chrome(ctx, '08', 'CREATURES · 8 K7 STATES × 8 DEPARTMENT FAMILIES · 64 PX', `BODY NEVER CHANGES WITH STATE · CLOSEST FAMILY PAIR ${Math.round(fams.min)}° (${fams.pair})`),
      ],
    };
  },
};

// ---------------------------------------------------------------- 09 zoom levels, the Conductor

const f09: FrameSpec = {
  id: '09-zoom',
  title: 'Creatures at every zoom level',
  defaultT: 4000,
  render(ctx, t) {
    const m = ctx.model530;
    const L = layoutDial(m, ctx.W, ctx.H, 0);
    const { s } = dialScene(ctx, m, t, {}, L);
    // A worker (20 px at rest, radius 10) in Clients at 9 o'clock.
    const target = L.creatures.find((c) => c.dept.slot === 2 && !c.agent.lead && c.agent.state === 'idle') ?? L.creatures[0];
    const radii = [2.5, 5, 8, 16, 40];
    const cw = ctx.W / 5;
    const top = 56;
    const th = 430;
    const views: View[] = radii.map((r, i) => ({
      rect: { x: i * cw, y: top, w: cw, h: th },
      camera: { scale: r / target.r, cx: target.x, cy: target.y + (r >= 16 ? 6 : 0) },
      scene: s,
      magnify: true,
    }));
    // The Conductor at 52 px in the core, and at 200 px as the Agents hero.
    const bh = ctx.H - top - th;
    const c1: Rect = { x: 0, y: top + th, w: ctx.W / 2, h: bh };
    const c2: Rect = { x: ctx.W / 2, y: top + th, w: ctx.W / 2, h: bh };
    views.push({ rect: c1, camera: { scale: 1.15, cx: 0, cy: 6 }, scene: s });
    views.push({ rect: c2, camera: { scale: 200 / 52, cx: L.conductor.x, cy: L.conductor.y + 9 }, scene: s });
    const lod = (r: number) =>
      r < LOD.diamond
        ? 'AGENT DIAMOND · NO SPHERE'
        : r < LOD.eyes
          ? 'SPHERE · NO EYES'
          : r < LOD.rig
            ? 'SPHERE · PLAIN ARC EYES'
            : r < LOD.window
              ? 'FULL RIG · GAZE, BLINK, RING'
              : 'FULL RIG · WINDOW AT FULL STRENGTH';
    views.push(
      chrome(ctx, '09', 'CREATURES INSIDE THE DIAL AT EVERY ZOOM LEVEL', `${target.agent.name.toUpperCase()} · CLIENTS · THE CONDUCTOR`, (b) =>
        panels(b, ctx, [
          ...radii.map((r, i) => ({ r: { x: i * cw, y: top, w: cw, h: th }, title: `RADIUS ${r} PX`, sub: lod(r) })),
          { r: c1, title: 'CONDUCTOR · 52 PX', sub: 'In the core: pearl, department ticks at 1.25r' },
          { r: c2, title: 'CONDUCTOR · 200 PX', sub: 'The Agents hero size' },
        ]),
      ),
    );
    return { views };
  },
};

// ---------------------------------------------------------------- 10 pulses

function pulsesAt(m: Model, L: DialLayout, t: number): Pulse[] {
  const out: Pulse[] = [];
  const live = L.creatures.filter((c) => c.agent.state !== 'disabled' && c.agent.state !== 'asleep' && c.dept.docs.length);
  live.forEach((c, i) => {
    if (i % 3 !== 0) return;
    const doc = c.dept.docs[(i * 7) % c.dept.docs.length];
    // Spread their progress over the 500 ms so the frame shows every stage of a pulse.
    const u = 0.12 + ((i * 37) % 76) / 100;
    out.push({ kind: i % 2 === 0 ? 'read' : 'write', agentId: c.agent.id, doc, t0: t - u * 500 });
  });
  void m;
  return out;
}

const f10: FrameSpec = {
  id: '10-pulses',
  title: 'Read and write pulses',
  defaultT: 4000,
  render(ctx, t) {
    const m = ctx.model530;
    const L = layoutDial(m, ctx.W, ctx.H, 0);
    const pulses = pulsesAt(m, L, t);
    const { s } = dialScene(ctx, m, t, { pulses, labels: true, crosses: false }, L);
    const big: Rect = { x: 0, y: 0, w: 900, h: ctx.H };
    const byId = new Map(L.creatures.map((c) => [c.agent.id, c]));
    const read = pulses.find((p) => p.kind === 'read')!;
    const write = pulses.find((p) => p.kind === 'write')!;
    const mid = (p: Pulse) => {
      const c = byId.get(p.agentId)!;
      const d = docPoint(L, c.dept, p.doc!);
      const u = easeInstrument((t - p.t0) / 500);
      const [a, z] = p.kind === 'read' ? [d, c] : [c, d];
      const head = { x: a.x + (z.x - a.x) * u, y: a.y + (z.y - a.y) * u };
      // Frame the dash and its creature together.
      return { x: (head.x + c.x) / 2, y: (head.y + c.y) / 2 };
    };
    const a: Rect = { x: 900, y: 56, w: ctx.W - 900, h: (ctx.H - 56) / 2 };
    const b2: Rect = { x: 900, y: 56 + (ctx.H - 56) / 2, w: ctx.W - 900, h: (ctx.H - 56) / 2 };
    const rc = byId.get(read.agentId)!;
    const wc = byId.get(write.agentId)!;
    return {
      views: [
        { rect: big, camera: { scale: 0.9, cx: 0, cy: 6 }, scene: s },
        { rect: a, camera: { scale: 3.2, cx: mid(read).x, cy: mid(read).y }, scene: s, magnify: true },
        { rect: b2, camera: { scale: 3.2, cx: mid(write).x, cy: mid(write).y }, scene: s, magnify: true },
        chrome(ctx, '10', 'READ AND WRITE PULSES · DASHES, NEVER BEADS', `${pulses.length} IN FLIGHT · AT MOST 32 · 500 MS EACH`, (b) =>
          panels(b, ctx, [
            { r: { x: 0, y: 56, w: 900, h: ctx.H - 56 }, title: 'KNOWLEDGE.READ AND .WRITE', sub: 'From real K6 events only; idle draws none' },
            { r: a, title: `READ · DOCUMENT → ${rc.agent.name.toUpperCase()}`, sub: 'A 6 px, 1 px dash in ink-100, band to creature' },
            { r: b2, title: `WRITE · ${wc.agent.name.toUpperCase()} → DOCUMENT`, sub: 'Creature to its band at the document’s age' },
          ]),
        ),
      ],
    };
  },
};

// ---------------------------------------------------------------- 11 calm

const f11: FrameSpec = {
  id: '11-calm',
  title: 'Calm · the dial as a still',
  defaultT: 4000,
  render(ctx, t) {
    const { s } = dialScene(ctx, ctx.model530, t);
    return {
      views: [
        { rect: full(ctx), camera: { scale: 1, cx: 0, cy: 0 }, scene: s, calm: true },
        chrome(ctx, '11', 'CALM · THE DIAL AS A STILL', 'STILL POSES · ARCS PARKED AT 45° · NO FRAMES AFTER SETTLE'),
      ],
    };
  },
};

export const FRAMES: FrameSpec[] = [f01, f02, f03, f04, f05, f06a, f06b, f07, f08, f09, f10, f11, f05f];
export const frameById = (id: string) => FRAMES.find((f) => f.id === id) ?? FRAMES.find((f) => f.id.startsWith(id));

// Exposed for the perf read and tests.
export { at, defaultGaze, drawHover, SHAPE_STATES, SHAPE_TYPES };
