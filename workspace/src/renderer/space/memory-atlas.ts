import type { graphLayout } from './agent-map';
import { oneLine } from '../../shared/activity';

export type MemoryLayout = ReturnType<typeof graphLayout>;
export type MemoryItem = MemoryLayout['nodes'][number];
type Point = { x: number; y: number };
export type Camera = Point & { k: number; flat: boolean; spread?: Map<string, Point>; progress?: number };
export const atlasCamera: Camera = { x: 540, y: 320, k: 1, flat: false };
export const flightMs = 1400;

export function wheelFactor(delta: number, pinch: boolean) {
  return Math.exp(Math.max(-.2, Math.min(.2, -delta * (pinch ? .006 : .0015))));
}

// The map stays on the ground. A 45 degree camera has equal vertical and depth components.
const focal = 1260, horizonOffset = 276, depth = 1.2 * Math.SQRT1_2, width = .85;
export function projectPoint(p: Point & { id?: string }, v: Camera) {
  const delta = p.id ? v.spread?.get(p.id) : undefined;
  const x = (p.x + (delta?.x ?? 0) - v.x) * v.k;
  const y = (p.y + (delta?.y ?? 0) - v.y) * v.k;
  if (v.flat) return { x: 540 + x, y: 320 + y, scale: 1 };
  // Clip below the near edge so points behind the camera cannot wrap back into view.
  const scale = focal / Math.max(1, focal - y * depth);
  return { x: 540 + x * width * scale, y: horizonOffset + y * depth * scale, scale };
}

/** Ray intersection with the plane, relative to the camera's ground target. */
export function groundOffset(p: Point, flat: boolean) {
  if (flat) return { x: p.x - 540, y: p.y - 320 };
  const y = p.y - horizonOffset, scale = Math.max(.1, 1 + y / focal);
  return { x: (p.x - 540) / (width * scale), y: y / (depth * scale) };
}

export function atlasPan(v: Camera, start: Point, end: Point) {
  const a = groundOffset(start, v.flat), b = groundOffset(end, v.flat);
  return { ...v, x: v.x + (a.x-b.x)/v.k, y: v.y + (a.y-b.y)/v.k };
}

export function atlasZoom(v: Camera, factor: number, at: Point = { x: 540, y: 320 }) {
  const k = Math.min(40, Math.max(.5, v.k * factor));
  const a = groundOffset(at, v.flat);
  return { ...v, x: v.x + a.x * (1/v.k - 1/k), y: v.y + a.y * (1/v.k - 1/k), k };
}

export function atlasSections(nodes: MemoryItem[], workspace = '') {
  const groups = new Map<string, MemoryItem[]>();
  for (const n of nodes) {
    if (workspace && n.workspace !== workspace) continue;
    const key = workspace ? n.folder : n.workspace;
    const group = groups.get(key);
    if (group) group.push(n);
    else groups.set(key, [n]);
  }
  return [...groups].map(([name, members]) => {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const n of members) {
      left = Math.min(left, n.x); top = Math.min(top, n.y);
      right = Math.max(right, n.x); bottom = Math.max(bottom, n.y);
    }
    return { name, workspace: workspace || name, folder: workspace ? name : '', color: members[0]!.color,
      nodes: members, x: (left+right)/2, y: (top+bottom)/2, w: right-left, h: bottom-top };
  }).sort((a,b) => a.x-b.x || a.y-b.y);
}

export type Section = ReturnType<typeof atlasSections>[number];
export function adjacentSection(sections: Section[], current: Section | undefined, step: 1 | -1) {
  const index = current ? sections.indexOf(current) : -1;
  if (index < 0) return step > 0 ? sections[0] : sections.at(-1);
  return sections[(index + step + sections.length) % sections.length];
}

/** A district is selectable across its point cloud, including gaps between dots. */
export function atlasHit(p: Point, positions: Map<MemoryItem, Point>, matched: Set<MemoryItem>,
  sections: Section[], current?: Section): { section?: Section; node?: MemoryItem } {
  let closest: MemoryItem | undefined, d = 56 ** 2;
  for (const [n, pos] of positions) {
    if (!matched.has(n)) continue;
    const distance = (p.x-pos.x)**2 + (p.y-pos.y)**2;
    if (distance < d) { closest = n; d = distance; }
  }
  if (!closest) return {};
  if (d <= 12**2 && (current || sections.length < 2)) return { node: closest };
  const key = current ? closest.folder : closest.workspace;
  const section = sections.find(s => s.name === key);
  return section && section !== current ? { section } : {};
}

/** Fit the district without relaying out the world. Only its members move apart. */
export function frameSection(section?: Section, flat = false): Camera {
  if (!section) return { ...atlasCamera, flat };
  const { x, y, w, h, nodes } = section;
  const k = Math.max(1.15, Math.min(10, 880 / w, 470 / h));
  const spread = new Map<string, Point>();
  if (nodes.length === 1) return { x, y, k, flat, spread: spread.set(nodes[0]!.id, {x:0,y:0}) };
  // A staggered lattice reserves a separate pick target even for coincident files.
  const gap = Math.min(30, Math.sqrt(236000 / nodes.length));
  const cols = Math.floor(950/gap), rows = Math.floor(466/(gap*.87));
  const occupied = new Uint8Array(cols*rows);
  const searched = new Uint32Array(cols*rows);
  const offsets = [{dx:0,dy:0}];
  let radius = 0;
  const extent = Math.min(1, .52 + nodes.length / 45);
  for (const node of nodes) {
    const anchor = projectPoint({ x: 540 + (node.x-x)*extent*880/(w || 1),
      y: 320 + (node.y-y)*extent*470/(h || 1) }, { ...atlasCamera, flat });
    const row = Math.round((anchor.y-304)/(gap*.87) + (rows-1)/2);
    const col = Math.round((anchor.x-540)/gap + (cols-1)/2 - (row%2-.5)/2);
    const origin = row*cols+col;
    for (let i = searched[origin] ?? 0; ; i++) {
      if (i === offsets.length) {
        const r = ++radius;
        for (let d = -r; d < r; d++) offsets.push({dx:d, dy:-r}, {dx:r,dy:d}, {dx:-d,dy:r}, {dx:-r,dy:-d});
      }
      const a = col + offsets[i]!.dx, b = row + offsets[i]!.dy;
      const slot = b*cols+a;
      if (a < 0 || a >= cols || b < 0 || b >= rows || occupied[slot]) continue;
      occupied[slot] = 1;
      searched[origin] = i+1;
      const p = {
        x: 540 + (a-(cols-1)/2 + (b%2-.5)/2 + .13*Math.sin(slot*238.1))*gap,
        y: 304 + ((b-(rows-1)/2)*.87 + .13*Math.cos(slot*67.3))*gap,
      };
      const d = groundOffset(p, flat);
      spread.set(node.id, { x: x + d.x/k - node.x, y: y + d.y/k - node.y });
      break;
    }
  }
  return { x, y, k, flat, spread };
}

/** Pull up between distant sections, then settle and open the destination. */
export function atlasFlight(from: Camera, to: Camera, progress: number): Camera {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const t = progress * progress * (3 - 2 * progress);
  const dx = to.x-from.x, dy = to.y-from.y;
  // Interpolate camera height so both landmarks fit at the midpoint of a long flight.
  const middle = 1 / Math.sqrt(from.k * to.k);
  const lift = Math.max(Math.hypot(dx,dy) / 1700, Math.abs(dx) / 900 - middle, Math.abs(dy) / 460 - middle);
  const height = 1 / (from.k ** (1-t) * to.k ** t) + 4*t*(1-t)*lift;
  const k = Math.max(.5, 1/height);
  const spread = new Map<string, Point>();
  from.spread?.forEach((p,id) => spread.set(id, { x:p.x*(1-t), y:p.y*(1-t) }));
  to.spread?.forEach((p,id) => {
    const a = spread.get(id);
    spread.set(id, { x: (a?.x ?? 0) + p.x*t, y: (a?.y ?? 0) + p.y*t });
  });
  return { x:from.x+dx*t, y:from.y+dy*t, k, flat:to.flat, spread, progress };
}

/** Keep the departing nodes lit until the surrounding ground comes into view. */
export function atlasLight(camera: Camera, id?: string) {
  const t = camera.progress ?? 1;
  if (t < .5 && id && camera.spread?.has(id)) return 1;
  return 4*t*(1-t);
}

export function scatterPoints(nodes: MemoryItem[]) {
  const groups = new Map<string, { inbound: number; outbound: number; members: MemoryItem[] }>();
  for (const node of nodes) {
    const { inbound } = node;
    const outbound = node.degree - inbound;
    const key = inbound + ':' + outbound;
    const group = groups.get(key) ?? { inbound, outbound, members: [] };
    group.members.push(node);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function axis(max: number) {
  const ticks = [0, 1];
  for (let step = 1; ticks.at(-1)! < max; step *= 10) ticks.push(2 * step, 5 * step, 10 * step);
  while (ticks.length > 2 && ticks.at(-2)! >= max) ticks.pop();
  return { ticks, scale: (n: number) => Math.log1p(n) / Math.log1p(ticks.at(-1)!) };
}

/** Keep a point's exact anchor and separate only circles that obscure one another. */
export function scatterLayout(nodes: MemoryItem[]) {
  const groups = scatterPoints(nodes).sort((a, b) => b.members.length - a.members.length);
  const horizontal = axis(Math.max(1, ...groups.map(p => p.inbound)));
  const vertical = axis(Math.max(1, ...groups.map(p => p.outbound)));
  const x = (n: number) => 96 + 913 * horizontal.scale(n);
  const y = (n: number) => 510 - 434 * vertical.scale(n);
  const points: (typeof groups[number] & Point & { r: number; anchor: Point })[] = [];
  for (const group of groups) {
    const anchor = { x: x(group.inbound), y: y(group.outbound) };
    const r = Math.min(23, 3.5 + Math.log2(group.members.length + 1) * 2);
    const close = points.filter(p => Math.abs(p.x - anchor.x) < 150 && Math.abs(p.y - anchor.y) < 150);
    let at = anchor;
    for (let i = 1; i < 200 && close.some(p => Math.hypot(p.x-at.x, p.y-at.y) < r + p.r + 3); i++) {
      const angle = i * 2.39996, distance = Math.sqrt(i) * 7;
      const a = anchor.x + distance * Math.cos(angle), b = anchor.y + distance * Math.sin(angle);
      if (a > 67 + r && a < 1060 - r && b > 39 + r && b < 545 - r) at = { x: a, y: b };
    }
    points.push({ ...group, anchor, ...at, r });
  }
  return { horizontal, vertical, points, x, y };
}

/** Keep labels upright and lay them out in screen space after projection. */
export function atlasLabels(graph: MemoryLayout, view: Camera, section?: Section, topics: Section[] = [],
  matched?: Set<MemoryItem>) {
  const placed: (Point & { w: number; text: string; workspace: string; folder?: string; color: string; nodeId?: string; anchor: Point })[] = [];
  // Reserve the actual screen positions of the opened notes before placing any labels.
  const cells = new Uint8Array(136*80);
  for (const n of section?.nodes ?? []) {
    const p = projectPoint(n,view);
    if (p.x >= 0 && p.x <= 1080 && p.y >= 0 && p.y < 640)
      cells[Math.floor(p.y/8)*136 + Math.floor(p.x/8)] = 1;
  }
  const blocked = (x: number, y: number, w: number, h: number) => {
    for (let j = Math.floor((y-h)/8); j <= (y+h)/8; j++)
      for (let i = Math.floor((x-w/2)/8); i <= (x+w/2)/8; i++)
        if (cells[j*136+i]) return true;
    return false;
  };
  const put = (p: Point, title: string, workspace: string, color: string, folder?: string, nodeId?: string) => {
    if (p.x < -24 || p.x > 1104 || p.y < -24 || p.y > 664) return;
    const text = oneLine(title, folder || nodeId ? 23 : 26);
    const w = text.length * (folder || nodeId ? 7.2 : 8.8) + 24;
    const offsets = nodeId ? [[0,-21],[0,21],[w/2+14,0],[-w/2-14,0],[w/2,-21],[-w/2,-21]]
      : section ? [[0,-26],[0,26],[0,-52],[0,52],[0,-78],[0,78],[w/2+18,0],[-w/2-18,0]] : [[0,0],[0,-28],[0,28],[0,-56],[0,56]];
    for (const [dx = 0, dy = 0] of offsets) {
      const x = Math.min(1070 - w / 2, Math.max(10 + w / 2, p.x + dx));
      const y = p.y + dy;
      if (y < 45 || y > 581 || placed.some(b => Math.abs(b.y-y) < 26 && Math.abs(b.x-x) < (b.w+w)/2+10)) continue;
      if (section && blocked(x,y,w,nodeId ? 10 : 14)) continue;
      placed.push({ x, y, w, text, workspace, color, folder, nodeId, anchor: p });
      break;
    }
  };
  if (section && !section.folder && topics.length > 1) {
    for (const topic of [...topics].sort((a,b) => b.nodes.length-a.nodes.length)) {
      if (placed.length >= 15) break;
      const candidates = topic.nodes.map(n => projectPoint(n, view));
      const center = candidates.reduce((sum,p) => sum+p.x,0)/candidates.length;
      const before = placed.length;
      // Try the top and sides of the district, then its interior.
      for (const p of candidates.sort((a,b) => a.y-b.y + .5*(Math.abs(a.x-center)-Math.abs(b.x-center)))) {
        put(p, topic.name, section.workspace, topic.color, topic.name);
        if (placed.length !== before) break;
      }
    }
  }
  if (!section) for (const c of graph.clusters) put(projectPoint(c, view), c.name, c.name, c.color);
  const bySize = section ? [] : [...graph.clouds].sort((a,b) => b.count - a.count);
  for (const first of [true, false]) {
    for (const c of bySize) {
      if (placed.length >= Math.min(24, 19 * view.k)) break;
      if (c.count < 3 && view.k < 2 || c.workspace === c.name) continue;
      if (first && placed.some(l => l.folder && l.workspace === c.workspace)) continue;
      if (!first && placed.some(l => l.folder === c.name && l.workspace === c.workspace)) continue;
      const p = projectPoint(c, view);
      put({ x: p.x, y: p.y - Math.min(55, c.ry * view.k * .47) }, c.name, c.workspace, c.color, c.name);
    }
  }
  if (section || (graph.clouds.length && (view.k >= 1.8 || graph.nodes.length <= 60))) {
    const members = section?.nodes ?? graph.nodes;
    for (const n of [...members].sort((a,b) => b.degree - a.degree)) {
      if (placed.length >= (section?.folder ? 24 : 18)) break;
      if (matched && !matched.has(n)) continue;
      const p = projectPoint(n, view);
      if (p.x > 60 && p.x < 1020 && p.y > 18 && p.y < 585) put(p, n.title, n.workspace, n.color, undefined, n.id);
    }
  }
  return placed;
}

/** Contour segments of the projected density, kept separate from actual links. */
export function terrain(points: Iterable<Point>) {
  const step = 12, width = 91, height = 54;
  const field = new Float32Array(width * height);
  for (const p of points) {
    const x = p.x / step, y = p.y / step;
    for (let j = Math.max(0, Math.ceil(y - 5)); j <= Math.min(height-1, y+5); j++) {
      for (let i = Math.max(0, Math.ceil(x - 5)); i <= Math.min(width-1, x+5); i++) {
        const weight = 1 - ((i-x)**2 + (j-y)**2) / 25;
        if (weight > 0) field[j*width+i]! += weight**3;
      }
    }
  }
  const peak = Math.max(...field);
  const lines: number[] = [];
  if (!peak) return lines;
  for (const level of [.025, .095, .24, .5]) {
    const threshold = peak * level;
    for (let j = 0; j < height-1; j++) for (let i = 0; i < width-1; i++) {
      const index = j*width+i;
      const a = field[index]!, b = field[index+1]!, c = field[index+width+1]!, d = field[index+width]!;
      if ((a >= threshold) !== (b >= threshold)) lines.push((i + (threshold-a)/(b-a))*step, j*step);
      if ((b >= threshold) !== (c >= threshold)) lines.push((i+1)*step, (j + (threshold-b)/(c-b))*step);
      if ((c >= threshold) !== (d >= threshold)) lines.push((i + (threshold-d)/(c-d))*step, (j+1)*step);
      if ((d >= threshold) !== (a >= threshold)) lines.push(i*step, (j + (threshold-a)/(d-a))*step);
    }
  }
  return lines;
}
