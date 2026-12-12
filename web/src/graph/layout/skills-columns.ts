/**
 * The Skills tree's column layout (W07 §5.2), picked automatically above
 * 200 skills and on phones. Pure: no DOM. Card px throughout.
 *
 * - One column per seat, in the radial's order. Width
 *   `(cardW − 48 − (D − 1)·12) / D`, at least 96 px. Past 10 seats the
 *   columns form two bands of equal height (246 px each in the 540 card).
 * - Inside a column: the seat's header (20 px), then each group's block: a
 *   14 px label row and its leaf dots in rows at a 12 px pitch wrapping to
 *   the column, 8 px between groups.
 * - A column that overflows drops to a 10 px pitch; if it still overflows
 *   it ends in "+N more" (the page filters the grid to that seat), and the
 *   leaves it can't show are hidden at that mark.
 * - The core has no place in columns: it is hidden at the card's top centre.
 */
import type { Size } from '../types';
import type { SkillsHierarchy } from './skills-group';
import { GLYPH, PAD, r2, type LaidNode, type MoreMark, type SkillsTreeLayout } from './skills-radial';

export const COL = { gap: 12, minW: 96, header: 20, label: 14, groupGap: 8, pitch: 12, tight: 10, more: 16, maxBand: 10 } as const;

/** Leaf radius at a pitch: 2r + 3 never exceeds the pitch. */
export function columnLeafR(pitch: number): number {
  return Math.max(GLYPH.leafMin, Math.min(3, (pitch - 3) / 2));
}

export function skillsColumns(h: SkillsHierarchy, size: Size): SkillsTreeLayout {
  const seats = h.seats;
  const D = seats.length;
  const nodes: LaidNode[] = [{ id: 'core', kind: 'core', x: r2(size.w / 2), y: PAD, r: GLYPH.core, parent: null, seat: -1, group: -1, label: h.caption, count: h.leaves, out: -Math.PI / 2, hidden: true }];
  const more: MoreMark[] = [];
  const columns: SkillsTreeLayout['columns'] = [];
  const inner = { x: PAD, y: PAD, w: Math.max(1, size.w - 2 * PAD), h: Math.max(1, size.h - 2 * PAD) };
  // Two bands past 10 seats, more when a narrow card can't hold the columns at 96 px.
  const fitPerBand = Math.max(1, Math.floor((inner.w + COL.gap) / (COL.minW + COL.gap)));
  const bands = Math.max(D > COL.maxBand ? 2 : 1, Math.ceil(D / fitPerBand));
  const perBand = Math.max(1, Math.ceil(D / bands));
  const colW = Math.max(COL.minW, (inner.w - (perBand - 1) * COL.gap) / perBand);
  const bandH = inner.h / bands;

  // Seats and groups first, leaves after (the radial's instance order).
  type Slot = { seat: number; group: number; first: number; n: number };
  const slots: Slot[] = [];
  const seatAt: { x: number; y: number }[] = [];
  seats.forEach((s, i) => {
    const band = Math.floor(i / perBand);
    const col = i % perBand;
    const x0 = inner.x + col * (colW + COL.gap);
    const y0 = inner.y + band * bandH;
    seatAt.push({ x: x0, y: y0 });
    columns.push({ seat: i, x: r2(x0), y: r2(y0), w: r2(colW), h: r2(bandH) });
    nodes.push({ id: s.id, kind: 'seat', x: r2(x0 + GLYPH.seat), y: r2(y0 + COL.header / 2), r: GLYPH.seat, parent: 'core', seat: i, group: -1, label: s.name, count: s.count, out: 0, hidden: false });
    s.groups.forEach((g, k) => {
      nodes.push({ id: g.id, kind: 'group', x: 0, y: 0, r: GLYPH.group, parent: s.id, seat: i, group: k, label: g.name, count: g.leaves.length, out: 0, hidden: false });
    });
  });
  seats.forEach((s, i) => {
    s.groups.forEach((g, k) => {
      slots.push({ seat: i, group: k, first: nodes.length, n: g.leaves.length });
      for (const l of g.leaves) nodes.push({ id: l.id, kind: 'leaf', x: 0, y: 0, r: 0, parent: g.id, seat: i, group: k, label: l.name, count: 0, out: 0, hidden: false });
    });
  });
  const groupIndex = new Map<string, number>();
  nodes.forEach((n, i) => {
    if (n.kind === 'group') groupIndex.set(n.id, i);
  });

  seats.forEach((s, i) => {
    const { x: x0, y: y0 } = seatAt[i];
    const bottom = y0 + bandH;
    const seatSlots = slots.filter((sl) => sl.seat === i);
    const height = (pitch: number) => {
      const per = Math.max(1, Math.floor((colW - 4) / pitch));
      let y = COL.header;
      seatSlots.forEach((sl, j) => {
        y += COL.label + Math.ceil(sl.n / per) * pitch;
        if (j < seatSlots.length - 1) y += COL.groupGap;
      });
      return y;
    };
    let pitch: number = COL.pitch;
    if (y0 + height(pitch) > bottom) pitch = COL.tight;
    const fits = y0 + height(pitch) <= bottom;
    const per = Math.max(1, Math.floor((colW - 4) / pitch));
    const r = columnLeafR(pitch);
    // Without room for everything, keep a row for "+N more" at the bottom.
    const limit = fits ? bottom : bottom - COL.more;
    let y = y0 + COL.header;
    let hiddenN = 0;
    const markX = x0;
    const markY = bottom - COL.more / 2;
    for (const sl of seatSlots) {
      const gIdx = groupIndex.get(s.groups[sl.group].id)!;
      const g = nodes[gIdx];
      const labelFits = y + COL.label + pitch <= limit;
      g.x = r2(x0 + GLYPH.group);
      g.y = r2(y + COL.label / 2);
      g.hidden = !labelFits;
      if (!labelFits) {
        g.x = r2(markX + GLYPH.group);
        g.y = r2(markY);
      }
      y += COL.label;
      for (let j = 0; j < sl.n; j++) {
        const row = Math.floor(j / per);
        const col = j % per;
        const cy = y + row * pitch + pitch / 2;
        const leaf = nodes[sl.first + j];
        leaf.r = r;
        if (labelFits && cy + pitch / 2 <= limit) {
          leaf.x = r2(x0 + 2 + col * pitch + pitch / 2);
          leaf.y = r2(cy);
        } else {
          leaf.hidden = true;
          leaf.x = r2(markX + 2 + pitch / 2);
          leaf.y = r2(markY);
          hiddenN++;
        }
      }
      y += Math.ceil(sl.n / per) * pitch + COL.groupGap;
    }
    if (hiddenN > 0) more.push({ seat: i, n: hiddenN, x: r2(markX), y: r2(markY), w: r2(colW) });
  });
  return { mode: 'columns', size, k: 1, nodes, index: new Map(nodes.map((n, i) => [n.id, i])), more, columns };
}
