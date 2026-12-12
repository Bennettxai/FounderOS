/**
 * The creature atlas bake (spec/v3/workstreams/B-brain.md §6.1, §6.9, B-47).
 *
 * Every DOM surface (roster, chat, notifications, Home, lists) draws baked
 * frames of the one creature shader rather than its own GPU context. The
 * bake renders, for each look in use, 4 frames per animated state and the
 * still pose for `error` and `disabled` (they never move), into one texture
 * at 64 px cells (128 px for the picker preview), in a worker with an
 * OffscreenCanvas WebGL2 context (bake.worker.ts).
 *
 * Cells are keyed by look (family token plus variant or swatch,
 * palette.ts `lookKey`), never by agent, so 1,000 agents need at most the
 * looks in use and always fit one 4096 px texture. Frame 0 of every state is
 * its still pose (Calm, reduced motion, and what a held avatar shows).
 * Deterministic: the same looks and inks give the same plan, the same
 * instance data and the same hash.
 *
 * Main thread here (planning, instance data, the worker call); GPU work in
 * the worker. The plan's cell layout is what `<Creature>` steps through with
 * CSS (no React render per frame).
 */
import { CREATURE_FLOATS } from './glsl';
import { LONG_AGO, packCreature, type CreatureInks, type CreatureInstance } from './gl';
import { hash01, AGENT_STATES, MOTION, type AgentState } from './rig';
import { lookKey, type CreatureColours, type HueFamily } from './palette';

export const MAX_TEXTURE = 4096;
export type AtlasPx = 64 | 128;
/** Frames per state: the still states hold one. */
export const FRAMES: Record<AgentState, number> = { idle: 4, asleep: 4, talking: 4, working: 4, needs_you: 4, error: 1, done: 4, disabled: 1 };
export const CELLS_PER_LOOK = AGENT_STATES.reduce((n, s) => n + FRAMES[s], 0);

/** Where a body sits in its cell (CSS px of the cell): the same frame as `<CreatureSvg>` (svg-markup.ts SVG_VIEWBOX). */
export function cellGeometry(px: number): { r: number; cx: number; cy: number } {
  const r = px / 2.9;
  return { r, cx: px / 2, cy: (px * 7) / 64 + r };
}

/** A look to bake: its key, its family, and its body (from palette.ts with resolved anchors). */
export type BakeLook = { key: string; family: HueFamily; colours: CreatureColours };

/** One state's frames for one look: the first cell's top left (px) and the frame count; frames run rightward. */
export type AtlasCell = { x: number; y: number; frames: number };
export type AtlasPlan = {
  px: AtlasPx;
  width: number;
  height: number;
  /** look key -> state -> cells. */
  cells: Record<string, Record<AgentState, AtlasCell>>;
  looks: string[];
};

/** Lay out looks (sorted by key) row by row; a state's frames never wrap a row. */
export function planAtlas(lookKeys: readonly string[], px: AtlasPx): AtlasPlan {
  const looks = [...new Set(lookKeys)].sort();
  const cols = Math.floor(MAX_TEXTURE / px);
  let col = 0;
  let row = 0;
  let maxCol = 0;
  const cells: AtlasPlan['cells'] = {};
  for (const k of looks) {
    const per = {} as Record<AgentState, AtlasCell>;
    for (const s of AGENT_STATES) {
      const n = FRAMES[s];
      if (col + n > cols) {
        col = 0;
        row++;
      }
      per[s] = { x: col * px, y: row * px, frames: n };
      col += n;
      maxCol = Math.max(maxCol, col);
    }
    cells[k] = per;
  }
  const height = looks.length ? (row + 1) * px : px;
  if (height > MAX_TEXTURE) throw new Error(`creature atlas: ${looks.length} looks need ${height} px, over ${MAX_TEXTURE}`);
  return { px, width: Math.max(px, maxCol * px), height, cells, looks };
}

/** How many looks one texture holds at a cell size. */
export function atlasCapacity(px: AtlasPx): number {
  const cols = Math.floor(MAX_TEXTURE / px);
  const perRow = Math.floor(cols / CELLS_PER_LOOK);
  // Greedy packing (no wrap inside a state) fits at least perRow looks per row, often more.
  return perRow * (MAX_TEXTURE / px);
}

/** The seed the bake draws every look with: timing is per agent in CSS (animation-delay), never in the cells. */
export const BAKE_SEED = 0;
const PHASE = hash01(BAKE_SEED, 7) * 10000;
const ceilTo = (v: number, step: number) => Math.ceil(v / step) * step;

/** One frame's recipe: the pass it is drawn in and how its instance differs from the still pose. */
export type FrameRecipe = { pass: string; calm: boolean; time: number; rScale?: number; stateT0?: number; talkMs?: number };

/** The time (ms) at which the bake seed is mid-blink. */
export function blinkTime(): number {
  const at = 1 * MOTION.blinkSlotMs + hash01(BAKE_SEED & 0xffffff, 1) * MOTION.blinkJitterMs;
  return at + MOTION.blinkMs / 2 - PHASE;
}

const STILL: FrameRecipe = { pass: 'calm', calm: true, time: 0 };

/** The 1 or 4 frames of a state. Frame 0 is always the still pose. */
export function frameRecipes(s: AgentState): FrameRecipe[] {
  const live = (pass: string, time: number, extra: Partial<FrameRecipe> = {}): FrameRecipe => ({ pass, calm: false, time, ...extra });
  const LIVE_T = 100_000;
  switch (s) {
    case 'idle':
      return [STILL, { ...STILL, rScale: 1 + MOTION.breatheAmp }, live('blink', blinkTime()), { ...STILL, rScale: 1 - MOTION.breatheAmp }];
    case 'asleep':
      return [STILL, { ...STILL, rScale: 1 + MOTION.breatheAmp }, STILL, { ...STILL, rScale: 1 - MOTION.breatheAmp }];
    case 'talking': {
      const base = ceilTo(PHASE, MOTION.echoMs) - PHASE + LIVE_T;
      return [STILL, ...[1, 2, 3].map((k) => live(`talk${k}`, base + (k * MOTION.echoMs) / 4, { talkMs: MOTION.echoMs }))];
    }
    case 'working': {
      const base = ceilTo(PHASE, MOTION.arcTurnMs) - PHASE + LIVE_T;
      return [STILL, ...[1, 2, 3].map((k) => live(`work${k}`, base + (k * MOTION.arcTurnMs) / 4))];
    }
    case 'needs_you':
      // A 4 px hop every 2,400 ms: frames at 75, 150 and 225 ms into the 300 ms hop.
      return [STILL, ...[1, 2, 3].map((k) => live('hop', LIVE_T, { stateT0: LIVE_T - (k * MOTION.needsHopMs) / 4 }))];
    case 'done':
      // One 6 px hop over 240 ms: frames at 60, 120 and 180 ms.
      return [STILL, ...[1, 2, 3].map((k) => live('hop', LIVE_T, { stateT0: LIVE_T - (k * MOTION.doneHopMs) / 4 }))];
    default:
      return [STILL];
  }
}

export type BakePass = { name: string; time: number; calm: boolean; data: Float32Array };

/** Every look's every frame as instances, grouped into one draw per pass (shared time and calm). */
export function bakePasses(plan: AtlasPlan, looks: readonly BakeLook[]): BakePass[] {
  const byKey = new Map(looks.map((l) => [l.key, l]));
  const groups = new Map<string, { time: number; calm: boolean; items: CreatureInstance[] }>();
  const { r, cx, cy } = cellGeometry(plan.px);
  for (const key of plan.looks) {
    const look = byKey.get(key);
    if (!look) continue;
    for (const s of AGENT_STATES) {
      const cell = plan.cells[key][s];
      frameRecipes(s).forEach((f, i) => {
        if (i >= cell.frames) return;
        let g = groups.get(f.pass);
        if (!g) groups.set(f.pass, (g = { time: f.time, calm: f.calm, items: [] }));
        g.items.push({
          x: cell.x + i * plan.px + cx,
          y: cell.y + cy,
          r: r * (f.rScale ?? 1),
          body: look.colours.body,
          low: look.colours.low,
          conductor: look.family === 'conductor',
          seed: BAKE_SEED,
          state: s,
          morphT0: LONG_AGO,
          stateT0: f.stateT0 ?? LONG_AGO,
          gaze: [0, 0],
          talkMs: f.talkMs ?? 0,
          slot: 8,
        });
      });
    }
  }
  return [...groups.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([name, g]) => {
      const data = new Float32Array(g.items.length * CREATURE_FLOATS);
      g.items.forEach((c, i) => packCreature(data, i, c));
      return { name, time: g.time, calm: g.calm, data };
    });
}

/** FNV-1a over the plan, the passes' instance bytes and the inks: the bake's input hash. */
export function bakeHash(plan: AtlasPlan, passes: readonly BakePass[], inks: CreatureInks): string {
  let h = 0x811c9dc5;
  const byte = (b: number) => {
    h ^= b & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  const str = (s: string) => {
    for (const b of new TextEncoder().encode(s)) byte(b);
  };
  str(JSON.stringify([plan.px, plan.width, plan.height, plan.looks, plan.cells]));
  str(JSON.stringify([inks.ground, inks.ink24, inks.ink56, inks.ink100, inks.signal, inks.alert]));
  for (const p of passes) {
    str(`${p.name}:${p.time}:${p.calm}`);
    const u8 = new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength);
    for (let i = 0; i < u8.length; i++) byte(u8[i]);
  }
  return h.toString(16).padStart(8, '0');
}

/** What the worker is asked to draw. */
export type BakeRequest = { id: number; width: number; height: number; inks: CreatureInks; passes: { time: number; calm: boolean; data: Float32Array }[]; blob: boolean };
export type BakeResponse = { id: number; bitmap: ImageBitmap | null; blob: Blob | null; ms: number; error?: string };

export type Atlas = { plan: AtlasPlan; hash: string; bitmap: ImageBitmap | null; url: string | null; ms: number };

/** The looks a list of creatures needs, with their bodies. */
export function looksFor(items: readonly { family: HueFamily; seed: number; swatch: number | null; colours: CreatureColours }[]): BakeLook[] {
  const out = new Map<string, BakeLook>();
  for (const it of items) {
    const key = lookKey(it.family, it.seed, it.swatch);
    if (!out.has(key)) out.set(key, { key, family: it.family, colours: it.colours });
  }
  return [...out.values()];
}

let worker: Worker | null = null;
let workerFailed = false;
let reqId = 0;
const pending = new Map<number, (r: BakeResponse) => void>();

function bakeWorker(): Worker | null {
  if (worker || workerFailed || typeof Worker === 'undefined') return worker;
  try {
    worker = new Worker(new URL('./bake.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<BakeResponse>) => {
      pending.get(ev.data.id)?.(ev.data);
      pending.delete(ev.data.id);
    };
    worker.onerror = () => {
      workerFailed = true;
      for (const [id, done] of pending) done({ id, bitmap: null, blob: null, ms: 0, error: 'worker failed' });
      pending.clear();
      worker = null;
    };
  } catch {
    workerFailed = true;
    worker = null;
  }
  return worker;
}

/**
 * Bake an atlas for these looks in the worker. Resolves with the plan and
 * hash always, and the bitmap and a blob URL when a GPU drew them (null
 * without WebGL2 or a worker: callers draw `<CreatureSvg>` instead).
 */
export async function bakeAtlas(looks: readonly BakeLook[], inks: CreatureInks, px: AtlasPx = 64, opts: { blob?: boolean } = {}): Promise<Atlas> {
  const plan = planAtlas(looks.map((l) => l.key), px);
  const passes = bakePasses(plan, looks);
  const hash = bakeHash(plan, passes, inks);
  const w = bakeWorker();
  if (!w || !plan.looks.length) return { plan, hash, bitmap: null, url: null, ms: 0 };
  const id = ++reqId;
  const res = await new Promise<BakeResponse>((resolve) => {
    pending.set(id, resolve);
    const req: BakeRequest = { id, width: plan.width, height: plan.height, inks, passes: passes.map((p) => ({ time: p.time, calm: p.calm, data: p.data })), blob: opts.blob !== false };
    w.postMessage(req, passes.map((p) => p.data.buffer as ArrayBuffer));
  });
  const url = res.blob && typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(res.blob) : null;
  return { plan, hash, bitmap: res.bitmap, url, ms: res.ms };
}
