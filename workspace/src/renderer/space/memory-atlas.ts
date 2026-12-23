import type { graphLayout } from './agent-map';
import { oneLine } from '../../shared/activity';

export type MemoryLayout = ReturnType<typeof graphLayout>;
export type MemoryItem = MemoryLayout['nodes'][number];
type Point = { x: number; y: number };
export type Camera = Point & {
  k: number; flat: boolean; pitch?: number; yaw?: number; spread?: Map<string, Point>; progress?: number;
};
export const atlasCamera: Camera = { x:540, y:320, k:1, flat:false, pitch:27, yaw:0 };
export const flightMs = 1900;

export function wheelFactor(delta: number, pinch: boolean) {
  return Math.exp(Math.max(-.08, Math.min(.08, -delta * (pinch ? .0026 : .00065))));
}

export const ratio = 510 / 290;
const degrees = Math.PI / 180;
const bearing = (angle: number) => angle - Math.round(angle/360)*360;

export function advanceOrbit(view: Camera, elapsedMs: number): Camera {
  // One turn in four minutes, with no jump when a window resumes.
  const elapsed = Math.min(66, Math.max(0, elapsedMs));
  return {...view, yaw: bearing((view.yaw ?? 0) + elapsed * .0015)};
}

export function easeView(view: Camera, target: Camera, elapsedMs: number): Camera {
  if (elapsedMs <= 0) return view;
  const dx = target.x - view.x, dy = target.y - view.y;
  const turn = bearing((target.yaw ?? 0) - (view.yaw ?? 0));
  const tilt = (target.pitch ?? 27) - (view.pitch ?? 27);
  const zoom = target.k / view.k;
  if (Math.hypot(dx, dy * ratio) * target.k < .15 && Math.abs(1 - zoom) < .0004 &&
    Math.abs(turn) + Math.abs(tilt) < .03) return target;
  const t = -Math.expm1(-Math.min(48, elapsedMs)/82);
  return {...target, x:view.x + t*dx, y:view.y + t*dy, k:view.k * zoom**t,
    yaw:bearing((view.yaw ?? 0) + t*turn), pitch:(view.pitch ?? 27) + t*tilt};
}

export function orbitBy(v:Camera, dx:number, dy:number): Camera {
  return {...v, flat:false, yaw:bearing((v.yaw ?? 0)+dx*.105),
    pitch:Math.min(90,Math.max(5,(v.flat ? 90 : v.pitch ?? 27)+dy*.09))};
}

// Both rendering and picking use this camera, including at the shallowest viewing angle.
function lens(v:Camera) {
  const yaw=(v.yaw ?? 0)*degrees, pitch=(v.pitch ?? 27)*degrees;
  const tilt=Math.sin(pitch), rise=Math.cos(pitch);
  const width=Math.min(.96,.48/tilt), height=width*tilt;
  const depth=Math.min(width*rise,2.6*height)/1790;
  // Center the projected rim, compensating for the longer foreground arc.
  const near = 510*height/(1-510*depth), far = 510*height/(1+510*depth);
  return {sin:Math.sin(yaw),cos:Math.cos(yaw),width,height,rise,cy:306-(near-far)/2,depth};
}

export function projectPoint(p:Point & {id?:string; z?:number}, v:Camera) {
  const delta=p.id ? v.spread?.get(p.id) : undefined;
  const x=(p.x+(delta?.x ?? 0)-v.x)*v.k, y=(p.y+(delta?.y ?? 0)-v.y)*v.k;
  if (v.flat) return {x:540+x,y:320+y,scale:1};
  const {sin,cos,width,height,cy,rise,depth}=lens(v);
  const u=x*cos-y*ratio*sin, row=x*sin+y*ratio*cos;
  const scale=1/Math.max(.07,1-row*depth);
  const elevation=delta ? 0 : (p.z ?? 0)*Math.min(2,v.k);
  return {x:540+u*width*scale,y:cy+(row*height-elevation*rise)*scale,scale};
}

export function groundOffset(p:Point, v:Camera) {
  if (v.flat) return {x:p.x-540,y:p.y-320};
  const {sin,cos,width,height,cy,depth}=lens(v);
  const row=(p.y-cy)/Math.max(.01,height+(p.y-cy)*depth);
  const u=(p.x-540)*(1-row*depth)/width;
  return {x:u*cos+row*sin,y:(row*cos-u*sin)/ratio};
}

function inside(v:Camera) {
  const r=Math.hypot(v.x-540,(v.y-320)*ratio);
  if (r<=510 || v.spread?.size) return v;
  return {...v,x:540+(v.x-540)*510/r,y:320+(v.y-320)*510/r};
}

export function atlasPan(v:Camera,start:Point,end:Point) {
  const a=groundOffset(start,v), b=groundOffset(end,v);
  return inside({...v,x:v.x+(a.x-b.x)/v.k,y:v.y+(a.y-b.y)/v.k});
}

export function atlasZoom(v:Camera,factor:number,at:Point={x:540,y:320}) {
  const k=Math.max(.5,Math.min(40,v.k*factor)), d=groundOffset(at,v);
  return inside({...v,k,x:v.x+d.x*(1/v.k-1/k),y:v.y+d.y*(1/v.k-1/k)});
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
  let closest: MemoryItem | undefined, d = (current ? 19 : 30) ** 2;
  for (const [n, pos] of positions) {
    if (!matched.has(n)) continue;
    const distance = (p.x-pos.x)**2 + (p.y-pos.y)**2;
    if (distance < d) { closest = n; d = distance; }
  }
  if (!closest) return {};
  if (d <= 12**2 && (current || sections.length < 2 || matched.size < positions.size)) return { node: closest };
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
    const row = Math.max(0, Math.min(rows-1, Math.round((anchor.y-304)/(gap*.87) + (rows-1)/2)));
    const col = Math.max(0, Math.min(cols-1, Math.round((anchor.x-540)/gap + (cols-1)/2 - (row%2-.5)/2)));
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
      const d = groundOffset(p, {...atlasCamera,flat});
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
  const turn = (to.yaw ?? 0)-(from.yaw ?? 0);
  return { x:from.x+dx*t, y:from.y+dy*t, k, flat:to.flat, spread, progress,
    yaw:(from.yaw ?? 0) + bearing(turn)*t,
    pitch:(from.pitch ?? 27)*(1-t)+(to.pitch ?? 27)*t };
}

/** Keep the departing nodes lit until the surrounding ground comes into view. */
export function atlasLight(camera: Camera, id?: string) {
  const t = camera.progress ?? 1;
  if (t < .5 && id && camera.spread?.has(id)) return 1;
  return 4*t*(1-t);
}

export function atlasLabels(graph: MemoryLayout, view: Camera, section?: Section, topics: Section[] = [],
  matched?: Set<MemoryItem>) {
  const placed: (Point & { w: number; text: string; workspace: string; folder?: string; color: string; nodeId?: string; anchor: Point; world: Point; hidden:boolean })[] = [];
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
  const hub=projectPoint(atlasCamera,view);
  const put = (p: Point, title: string, workspace: string, color: string, folder?: string, node?: MemoryItem) => {
    const nodeId = node?.id;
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
      if (!section && Math.abs(x-hub.x)<w/2+33 && Math.abs(y-hub.y)<54) continue;
      const d=groundOffset(p,view);
      const world=node ?? {x:view.x+d.x/view.k,y:view.y+d.y/view.k};
      placed.push({ x, y, w, text, workspace, color, folder, nodeId, anchor:p, world, hidden:false });
      break;
    }
  };
  if (!section && matched && matched.size < graph.nodes.length) {
    for (const node of matched) {
      if (placed.length >= 18) break;
      put(projectPoint(node, view), node.title, node.workspace, node.color, undefined, node);
    }
    return placed;
  }
  if (section && !section.folder && topics.length > 1) {
    for (const topic of [...topics].sort((a,b) => b.nodes.length-a.nodes.length)) {
      if (placed.length >= 15) break;
      const candidates = topic.nodes.filter(n=>!matched || matched.has(n)).map(n => projectPoint(n, view));
      if (!candidates.length) continue;
      const center = candidates.reduce((sum,p) => sum+p.x,0)/candidates.length;
      const before = placed.length;
      // Try the top and sides of the district, then its interior.
      for (const p of candidates.sort((a,b) => a.y-b.y + .5*(Math.abs(a.x-center)-Math.abs(b.x-center)))) {
        put(p, topic.name, section.workspace, topic.color, topic.name);
        if (placed.length !== before) break;
      }
    }
  }
  if (!section) {
    // Reserve the directory's one overview caption before other sectors compete for space.
    const first = graph.clusters.find(c=>c.name===graph.agentWorkspace);
    if (first) put(projectPoint(first,view),first.name,first.name,first.color);
    for (const c of graph.clusters) if (c!==first) put(projectPoint(c, view), c.name, c.name, c.color);
  }
  const bySize = section || view.k >= 1.8 ? [] : [...graph.clouds].sort((a,b) => b.count - a.count);
  for (const first of [true, false]) {
    for (const c of bySize) {
      if (placed.length >= Math.min(24, 19 * view.k)) break;
      if (c.workspace===graph.agentWorkspace || c.count < 3 && view.k < 2 || c.workspace === c.name) continue;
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
      if (!section && n.workspace===graph.agentWorkspace) continue;
      if (matched && !matched.has(n)) continue;
      const p = projectPoint(n, view);
      if (p.x > 60 && p.x < 1020 && p.y > 18 && p.y < 585) put(p, n.title, n.workspace, n.color, undefined, n);
    }
  }
  return placed;
}

// Keep the chosen caption and its offset fixed while the camera turns.
export function anchorLabels(labels:ReturnType<typeof atlasLabels>,view:Camera) {
  const occupied:typeof labels=[];
  const hub=projectPoint(atlasCamera,view);
  return labels.map(l=>{
    const p=projectPoint(l.world,view);
    const x=p.x+l.x-l.anchor.x, y=p.y+l.y-l.anchor.y;
    const hidden=x<l.w/2 || x>1080-l.w/2 || y<32 || y>596 ||
      (!view.spread && Math.abs(x-hub.x)<l.w/2+31 && Math.abs(y-hub.y)<52) ||
      occupied.some(b=>Math.abs(b.y-y)<24 && Math.abs(b.x-x)<(b.w+l.w)/2+5);
    const next={...l,x,y,hidden,anchor:p};
    if (!hidden) occupied.push(next);
    return next;
  });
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
