/**
 * Level 1 geometry, the dial (spec/v3/workstreams/B-brain.md §5.1, B-15):
 * pure. R = 0.42 min(W, H) (0.40 w on phones), centred at (0, 0). Bearings
 * are degrees, 000 at 12 o'clock, clockwise; `rotation` turns every bearing
 * and the labels stay upright (the renderer draws type unrotated).
 */
import { at } from '../scene/build';
import { ageRadius, idSpread, type Agent, type Department, type FxDocument, type FxSkill, type Model } from '../model';

export type Pt = { x: number; y: number };
export type CreatureSlot = Pt & { r: number; agent: Agent; dept: Department; bearing: number };
export type SkillSlot = Pt & { skill: FxSkill; dept: Department; bearing: number };

export type DialLayout = {
  W: number;
  H: number;
  R: number;
  rotation: number;
  sectors: { dept: Department; bearing: number; b0: number; b1: number }[];
  creatures: CreatureSlot[];
  skills: SkillSlot[];
  plus: { dept: Department; n: number; x: number; y: number; bearing: number }[];
  sources: (Pt & { bearing: number })[];
  conductor: Pt & { r: number };
  coreR: number;
};

/** The dial radius at 1440 x 900, where §5.1's creature sizes are given. */
export const REF_R = 378;

/** Pure geometry for the dial (rotation in degrees turns every bearing; labels stay upright). */
/** Label room the dial keeps (§5.1 labels at 1.05R): full names, numerals only (phones, B-25), or none (small windows). */
export type LabelMode = 'full' | 'numerals' | 'none';

/** Phones (stage narrower than 600 px) take numerals only on labels (B-25). */
export const PHONE_W = 600;

/**
 * The dial's radius: 0.42 min(W, H) (0.40 W on phones), shrunk only as far as
 * keeps every label on the stage with 8 px to spare: a label's name and mono
 * line stack 26 px beyond 1.05R + 12 at the top and bottom, and a side label
 * needs about 160 px of width.
 */
export function dialRadius(W: number, H: number, labels: LabelMode = W < PHONE_W ? 'numerals' : 'full'): number {
  const base = W < PHONE_W ? 0.4 * W : 0.42 * Math.min(W, H);
  if (labels === 'none') return Math.max(8, Math.min(base, (Math.min(W, H) / 2 - 8) / 1.0));
  const side = labels === 'full' ? 176 : 64;
  const fitH = (H / 2 - 46) / 1.05;
  const fitW = (W / 2 - side) / 1.05;
  return Math.max(8, Math.min(base, fitH, fitW));
}

export function layoutDial(model: Model, W: number, H: number, rotation = 0, labels?: LabelMode): DialLayout {
  const R = dialRadius(W, H, labels);
  // Creature sizes are §5.1's at the 1440 x 900 reference (R = 378) and shrink with the dial below it, never grow.
  const size = Math.min(1, R / REF_R);
  const N = model.depts.length;
  const width = 360 / N;
  const sectors = model.depts.map((dept, i) => {
    const bearing = 180 + i * width + rotation;
    return { dept, bearing, b0: bearing - width / 2, b1: bearing + width / 2 };
  });
  const creatures: CreatureSlot[] = [];
  const skills: SkillSlot[] = [];
  const plus: DialLayout['plus'] = [];
  for (const sec of sectors) {
    const agents = [...sec.dept.agents].sort((a, b) => Number(b.lead) - Number(a.lead));
    // Rows about the agent orbit (0.40R): one row for 3 or fewer; else staggered rows outward then inward,
    // each a pitch apart (a lead's and a worker's radii plus 3 px), so no two creatures ever touch.
    const pitch = Math.max(27 * size, 24 * size + 3);
    const rowRadii = agents.length <= 3 ? [0.4 * R] : [0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 3.5, -3.5].map((o) => 0.4 * R + o * pitch).filter((r) => r > 0.2 * R && r < 0.62 * R);
    let k = 0;
    const radius = (a: Agent) => (a.lead ? 14 : 10) * size;
    // Neighbours in a row sit their radii plus a 4 px gap apart (as chords), whatever their sizes.
    const GAP = Math.max(3, 4 * size);
    for (const rr of rowRadii) {
      if (k >= agents.length) break;
      const r = rr;
      // At most 92% of the sector, and never closer than the gap to the next sector's row.
      const arcMax = Math.min(r * width * (Math.PI / 180) * 0.92, r * width * (Math.PI / 180) - GAP - 1, 2 * Math.PI * r * 0.98);
      const row: Agent[] = [agents[k]];
      let used = 0;
      const steps: number[] = [];
      while (k + row.length < agents.length) {
        const next = agents[k + row.length];
        const chord = radius(row[row.length - 1]) + radius(next) + GAP;
        const ang = 2 * Math.asin(Math.min(1, chord / (2 * r)));
        // The row's span, end creatures' radii included, stays inside 92% of the sector.
        if ((used + ang) * r + radius(row[0]) + radius(next) > arcMax) break;
        used += ang;
        steps.push(ang * (180 / Math.PI));
        row.push(next);
      }
      let b = sec.bearing - (used * (180 / Math.PI)) / 2;
      row.forEach((a, j) => {
        if (j) b += steps[j - 1];
        const [x, y] = at(0, 0, b, r);
        creatures.push({ x, y, r: radius(a), agent: a, dept: sec.dept, bearing: b });
      });
      k += row.length;
    }
    // Skills: at most 8 at rest, spread over 80% of the sector, then "+N".
    const shown = sec.dept.skills.slice(0, 8);
    const rS = 0.56 * R;
    shown.forEach((s, j) => {
      const b = sec.bearing + ((j + 0.5) / shown.length - 0.5) * width * 0.8;
      const [x, y] = at(0, 0, b, rS);
      skills.push({ x, y, skill: s, dept: sec.dept, bearing: b });
    });
    const extra = sec.dept.skills.length - shown.length;
    if (extra > 0) {
      const b = sec.bearing + width * 0.44;
      const [x, y] = at(0, 0, b, rS);
      plus.push({ dept: sec.dept, n: extra, x, y, bearing: b });
    }
  }
  const sources = model.sources.map((_, i) => {
    const bearing = (i * 360) / Math.max(1, model.sources.length) + rotation;
    const [x, y] = at(0, 0, bearing, 0.26 * R);
    return { x, y, bearing };
  });
  const coreR = 0.16 * R;
  return { W, H, R, rotation, sectors, creatures, skills, plus, sources, conductor: { x: 0, y: -coreR * 0.3, r: 26 * size }, coreR };
}

/** Document bins for one sector between radii f0 and f1 (fractions of R): 24 bins by age. */
export function binsFor(docs: FxDocument[], f0: number, f1: number, nBins = 24): { count: number; recent: number; frac: number }[] {
  const out = Array.from({ length: nBins }, (_, i) => ({ count: 0, recent: 0, frac: f0 + ((i + 0.5) / nBins) * (f1 - f0) }));
  for (const d of docs) {
    const k = (ageRadius(d.age_days) - 0.2) / 0.72; // 0 old .. 1 today
    const i = Math.min(nBins - 1, Math.max(0, Math.floor(k * nBins)));
    out[i].count++;
    if (d.age_days < 7) out[i].recent++;
  }
  return out;
}

/** Quartile thresholds of the non-empty bin counts across the workspace. */
export function quartiles(counts: number[]): [number, number, number] {
  const xs = counts.filter((c) => c > 0).sort((a, b) => a - b);
  if (!xs.length) return [1, 1, 1];
  const q = (p: number) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))];
  return [q(0.25), q(0.5), q(0.75)];
}

/** Stroke width (device px) and ink of one bin (§5.3). */
export function binStyle(count: number, recent: number, q: [number, number, number]): { width: number; ink: 'ink24' | 'ink56' | 'ink100' } {
  const width = count <= q[0] ? 1 : count <= q[1] ? 2 : count <= q[2] ? 3 : 4;
  const share = recent / Math.max(1, count);
  return { width, ink: share >= 0.5 ? 'ink100' : share >= 0.15 ? 'ink56' : 'ink24' };
}

/** Default gaze (§6.5): outward along the sector bearing, 0.1 rad up. */
export function defaultGaze(bearing: number): [number, number] {
  const s = Math.sin((bearing * Math.PI) / 180);
  const cc = Math.cos((bearing * Math.PI) / 180);
  return [Math.max(-0.45, Math.min(0.45, s * 0.42)), Math.max(-0.45, Math.min(0.45, 0.1 + cc * 0.25))];
}

/** Where a document sits on the L1 band of its department (age radius compressed into 0.64R to 0.86R). */
export function docPoint(L: DialLayout, dept: Department, doc: FxDocument): Pt {
  const sec = L.sectors.find((s) => s.dept.slot === dept.slot)!;
  const k = (ageRadius(doc.age_days) - 0.2) / 0.72;
  const r = (0.64 + k * 0.22) * L.R;
  const half = (360 / L.sectors.length) * 0.42;
  const bearing = sec.bearing + (idSpread(doc.id) * 2 - 1) * half;
  const [x, y] = at(0, 0, bearing, r);
  return { x, y };
}
