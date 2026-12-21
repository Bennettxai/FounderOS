import { latestPerAgent, oneLine } from '../../shared/activity';
import { buildOrg, CONDUCTOR_ID, flattenNodes } from '../../shared/org';
import type { OptimalMapResult } from '../../shared/optimal-map';
import type { OkOrg } from './tiles/AgentsBoard';

const atlasColors = ['#96b3d2', '#adc8eb', '#c6b69d', '#a9b3c6', '#a9c9e5', '#9db5dc', '#bfaea9', '#b2adbf', '#a3bac8', '#90aed0'];
const mapColors = ['#aebeec','#b99fde','#ca8d98','#93c3d0','#c5bfd4','#dc9ca2','#9db5da','#b1c5d8','#b8a7c9','#91c5b1'];
const palette = atlasColors.map(color => 'color-mix(in srgb, ' + color + ', var(--g-ink) var(--map-contrast, 0%))');
const positions = ['sales', 'finances', 'clients', 'marketing', 'tech', 'communications'];

export const ACTIVE_ORG_MS = 15_000;

export function isAgentRunning(status: string) {
  return /^(working|running)$/i.test(status.trim());
}

export function buildTeams(data: OkOrg, stale = false) {
  const org = buildOrg(data.departments, data.agents);
  const now = Date.parse(data.fetchedAt);
  const last = new Map(latestPerAgent(data.activity ?? [], data.agents.length).map(e => [e.agentId, e]));
  const groups = org.pillars.map(p => ({ id: p.department.id, name: p.department.name, roots: p.roots }));
  if (org.unassigned.length) groups.push({ id: 'unassigned', name: 'Unassigned', roots: org.unassigned });
  const rank = (name: string) => {
    const i = positions.findIndex(p => name.toLowerCase().startsWith(p));
    return i === -1 ? positions.length : i;
  };
  return groups.sort((a,b) => rank(a.name) - rank(b.name)).map(({ id, name, roots }, index) => ({
    id, name, color: palette[index % palette.length]!, angle: index * 360 / groups.length,
    agents: flattenNodes(roots).map(({ agent }) => {
      const event = last.get(agent.id);
      const age = now - Date.parse(event?.at ?? '');
      const tools = [...new Set(agent.tools.map(tool => tool.trim()).filter(Boolean))];
      return { ...agent, tools, event, recent: !stale && age >= 0 && age < ACTIVE_ORG_MS,
        running: !stale && isAgentRunning(agent.status) };
    }),
  }));
}

export type Team = ReturnType<typeof buildTeams>[number];
export type Member = Team['agents'][number];
type Point = { x: number; y: number };

export function orbitPoint(r: number, degrees: number): Point {
  const angle = degrees * Math.PI / 180;
  return { x: 540 + r * Math.cos(angle), y: 320 + r * Math.sin(angle) };
}
export const pair = (p: Point) => p.x.toFixed(1) + ' ' + p.y.toFixed(1);

export function arc(r: number, angle: number, span: number) {
  return 'M' + pair(orbitPoint(r, angle - span)) + 'A' + r + ' ' + r + ' 0 0 1 ' + pair(orbitPoint(r, angle + span));
}

export const guides = [174, 222] as const;
const cubic = (a: Point, b: Point, end: Point) => 'C' + pair(a) + ' ' + pair(b) + ' ' + pair(end);

function vertical(from: Point, to: Point) {
  const y = (from.y + to.y) / 2;
  return cubic({ x: from.x, y }, { x: to.x, y }, to);
}

// Keep the same three curves in both layouts so the existing paths can open in place.
export function arm(angle: number, index: number, count: number, open: boolean, span = 24, toolCount = 0) {
  const t = count > 1 ? (2 * index / (count - 1) - 1) : 0;
  const spread = Math.max(1, span - 4);
  const direction = angle + spread * t;
  const groups = Math.ceil(count / 3);
  const group = Math.floor(index * groups / count);
  const fork = angle + spread * 1.6 * ((group + .5) / groups - .5);
  const radius = open ? 21 : Math.min(16, span * .78);
  const start = open ? { x: 540, y: 549 } : orbitPoint(110 + radius, angle);
  const head = open ? { x: 540 + t * 264, y: 365 + t*t * 102 } : orbitPoint(111, angle);
  const knee = open ? { x: 540 + t * 402, y: 244 + t*t * 139 } : orbitPoint(guides[0], fork);
  const tip = open ? { x: 540 + t * 452, y: 114 + t*t * 199 } : orbitPoint(count > 9 && index % 2 ? guides[1] : 246, direction);

  // Project tools and their shared junction on the branch axis, including during expansion.
  const axis = (open ? -90 : direction) * Math.PI / 180;
  const dx = Math.cos(axis), dy = Math.sin(axis);
  const at = (back: number, side = 0) => ({ x: tip.x - dx * back - dy * side, y: tip.y - dy * back + dx * side });
  const end = toolCount > 1 ? at(open ? 20 : 24) : tip;
  const tools = Array.from({ length: toolCount }, (_, i) => {
    const side = (i - (toolCount - 1) / 2) * (open ? 24 : 14);
    const point = at(0, side);
    return { point, path: toolCount > 1 ? 'M' + pair(end) + cubic(at(11), at(12, side), point) : undefined };
  });
  const path = 'M' + pair(start) + (open
    ? vertical(start, head) + vertical(head, knee) + vertical(knee, end)
    : cubic(start, start, orbitPoint(132, angle))
      + cubic(orbitPoint(142, angle), orbitPoint(148, fork), knee)
      + cubic(orbitPoint(195, fork), orbitPoint(203, direction), end));
  return { head, knee, tip, path, tools, radius };
}

type Workspaces = Extract<OptimalMapResult, { ok: true }>['workspaces'];

type Area = Point & { w: number; h: number };

const ellipse = (angle:number,r:number) => ({x:540+r*Math.cos(angle),y:320+r*Math.sin(angle)*290/510});

// Divide the long edge at a weighted median. Small groups keep enough room for a label.
function regions<T extends { nodes: unknown[] }>(groups: T[], area: Area, place: (group: T, area: Area) => void) {
  if (groups.length === 1) return place(groups[0]!, area);
  if (!groups.length) return;
  const weight = (g: T) => Math.max(6, g.nodes.length ** .6);
  const total = groups.reduce((sum, g) => sum + weight(g), 0);
  let mid = 1, left = weight(groups[0]!);
  while (mid < groups.length - 1 && left + weight(groups[mid]!) / 2 < total / 2) left += weight(groups[mid++]!);
  const split = area.w > area.h ? 'w' : 'h';
  const start = split === 'w' ? 'x' : 'y';
  const cut = area[split] * left / total;
  regions(groups.slice(0, mid), { ...area, [split]: cut }, place);
  regions(groups.slice(mid), { ...area, [split]: area[split] - cut, [start]: area[start] + cut }, place);
}

// A deterministic starting layout keeps the same neighborhood in view after a refresh.
export function graphLayout(workspaces: Workspaces, workspace = '', localId = '', depth = 1) {
  const all = workspaces.filter(w => w.nodes.length).sort((a, b) => b.nodes.length - a.nodes.length || a.name.localeCompare(b.name));
  const groups = workspace ? all.filter(w=>w.name===workspace) :
    all.filter((_,i)=>!(i%2)).concat(all.filter((_,i)=>i%2===1));
  let nodes = groups.flatMap(w => {
    const color = mapColors[all.indexOf(w) % mapColors.length]!;
    const cx=540,cy=320;
    return [...w.nodes].sort((a,b) => a.id.localeCompare(b.id)).map((node, j) => {
      // A single topic still needs a clear center for Conductor. Larger groups fill the annulus evenly.
      const small = w.nodes.length <= 9;
      const angle = small ? j * 2 * Math.PI / w.nodes.length : j * 2.399963;
      const radius = small ? 362 : Math.sqrt(178 ** 2 + j / w.nodes.length * (450 ** 2 - 178 ** 2));
      return { ...node, workspace: w.name, origin: w.source, color, cx, cy, degree: 0, inbound: 0,
        z: 0, ...ellipse(angle, radius) };
    });
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  let edges = groups.flatMap(w => w.edges.flatMap(e => {
    const source = byId.get(e.source), target = byId.get(e.target);
    if (!source || !target || source === target) return [];
    source.degree++; target.degree++; target.inbound++;
    return [{ source, target, kind: e.kind }];
  })).sort((a,b) => a.source.id.localeCompare(b.source.id) || a.target.id.localeCompare(b.target.id));
  const center = byId.get(localId);
  if (center) {
    // Place all three levels before filtering so a depth change never moves an existing topic.
    const levels = new Map([[center, 0]]);
    center.x = 540;
    center.y = 320;
    for (let level = 1; level <= 3; level++) {
      const next = new Set<typeof center>();
      for (const { source, target } of edges) {
        if (levels.has(source) !== levels.has(target)) next.add(levels.has(source) ? target : source);
      }
      if (!next.size) break;
      for (const n of next) levels.set(n, level);
    }
    const order = [...levels.keys()].slice(1);
    const farthest = Math.max(...levels.values());
    order.forEach((n, i) => {
      const level = levels.get(n)!;
      const ring = order.length <= 24 ? order.filter(m => levels.get(m) === level) : null;
      const angle = ring ? ring.indexOf(n) * 2 * Math.PI / ring.length + level * .73 : i * 2.4;
      const r = ring ? (level+1)/(farthest+1) : Math.sqrt((i+1)/order.length);
      n.x = 540 + Math.cos(angle) * 412 * r;
      n.y = 320 + Math.sin(angle) * 246 * r;
    });
    nodes = nodes.filter(n => (levels.get(n) ?? Infinity) <= depth);
    edges = edges.filter(e => (levels.get(e.source) ?? Infinity) <= depth && (levels.get(e.target) ?? Infinity) <= depth);
  }
  const clouds: (Point & { z: number; rx: number; ry: number; name: string; workspace: string; color: string; count: number })[] = [];
  const sectors = center ? [] : groups;
  const agentWorkspace = sectors.find(w=>w.source==='organization' &&
    w.nodes.some(n=>n.kind==='team' || n.kind==='agent' || n.agentId))?.name;
  const dense = !center && (agentWorkspace!==undefined || groups.length>1 || nodes.length>160 || groups.some(g=>g.nodes.some(n=>n.folder!==g.nodes[0]!.folder)));
  const inner = 103;
  // Map each topic's partition to angular distance and squared radius, so records occupy equal areas.
  const floor = Math.max(15,nodes.length/100);
  const weights = sectors.map(w=>Math.pow(Math.max(w.nodes.length,floor),.92));
  const total = weights.reduce((a,b)=>a+b,0);
  let start=0;
  const clusters = (dense ? sectors : []).map((ws,i)=>{
    const span=2*Math.PI*weights[i]!/total;
    const gap=Math.min(.01,span*.05), from=start+gap, to=start+span-gap;
    start+=span;
    const width=(to-from)*(inner+485)/2;
    const at = (u:number,v:number)=>ellipse(from+(to-from)*u/width,Math.sqrt(inner**2+v*(485+inner)));
    const cluster=at(width/2,(485-inner)/2);
    const folders=new Map<string,typeof nodes>();
    for (const item of ws.nodes) {
      const set=folders.get(item.folder) ?? [];
      set.push(byId.get(item.id)!);
      folders.set(item.folder,set);
    }
    const topics=Array.from(folders,([name,nodes])=>({name,nodes})).sort((a,b)=>b.nodes.length-a.nodes.length || a.name.localeCompare(b.name));
    const color=byId.get(ws.nodes[0]!.id)!.color;
    regions(topics,{x:0,y:0,w:width,h:485-inner},(topic,box)=>{
      const cx=box.x+box.w/2,cy=box.y+box.h/2;
      const members=topic.nodes.sort((a,b)=>b.degree-a.degree || a.id.localeCompare(b.id));
      const rx=box.w*.48,ry=box.h*.48;
      clouds.push({...at(cx,cy),rx,ry,z:0,workspace:ws.name,name:topic.name,count:members.length,color});
      members.forEach((node,j)=>{
        const angle=j*2.399963;
        const radius=Math.sqrt(j/members.length);
        Object.assign(node,at(cx+rx*radius*Math.cos(angle),cy+ry*radius*Math.sin(angle)),{
          cx:cluster.x,cy:cluster.y,z:Math.min(65,10*Math.log2(node.degree+1)),
        });
      });
    });
    return {...cluster,name:ws.name,color,from,to,count:ws.nodes.length};
  });
  // Only Conductor leaves its sector. Its real links meet the central Ask button.
  const hub=agentWorkspace && nodes.find(n=>n.workspace===agentWorkspace && n.agentId===CONDUCTOR_ID);
  if (hub) Object.assign(hub,ellipse(0,0),{z:0});
  // The overview traces short local links. Selection always uses the full set.
  const distance = (e: typeof edges[number]) => Math.hypot(e.source.x - e.target.x, e.source.y - e.target.y);
  const lineCount = new Map(nodes.map(n => [n, 0]));
  const overview = edges.length <= 2 * nodes.length ? edges : [...edges].sort((a,b) => distance(a) - distance(b))
    .filter(({ source, target }) => {
      const a = lineCount.get(source)!, b = lineCount.get(target)!;
      if (a >= 2 && b >= 2) return false;
      lineCount.set(source, a + 1);
      lineCount.set(target, b + 1);
      return true;
    });

  // Reserve label space once, independently of the pointer and search selection.
  const ranked = [...nodes].sort((a,b) => Number(b === center) - Number(a === center) || b.degree - a.degree);
  return { nodes, edges, overview, clusters, clouds, agentWorkspace,
    labels: dense ? [] : memoryLabels(ranked, clusters, false), detailLabels: dense ? [] : memoryLabels(ranked, clusters, true) };
}

function memoryLabels<T extends Point & { title: string; workspace: string; cx: number }>(nodes: T[], clusters: Point[], detail: boolean) {
  const labels: Array<Point & { node: typeof nodes[number]; text: string; width: number }> = [];
  for (const node of nodes.slice(0, 180)) {
    if (labels.length >= (detail ? 64 : 12)) break;
    if (!detail && clusters.length && labels.filter(l => l.node.workspace === node.workspace).length >= (node.cx === 540 ? 5 : 2)) continue;
    const text = oneLine(node.title, nodes.length > 40 ? 15 : 22);
    if (labels.some(l => l.text === text && l.node.workspace === node.workspace)) continue;
    const width = text.length * (detail ? 6.8 : 10.5) + 12;
    const offset = detail ? 22 : 30;
    for (const [dx,dy] of [[0,-offset], [0,offset], [width/2+16,0], [-width/2-16,0]] as const) {
      const x = node.x + dx, y = node.y + dy;
      if (x < width/2 || x > 1080 - width/2 || y < 14 || y > 626) continue;
      if (clusters.some(c => Math.abs(x-c.x) < width/2 + 128 && Math.abs(y-c.y) < 36)) continue;
      if (labels.some(l => Math.abs(x-l.x) < (width+l.width)/2 + 8 && Math.abs(y-l.y) < (detail ? 18 : 29))) continue;
      if (nodes.some(n => Math.abs(x-n.x) < width/2 + 9 && Math.abs(y-n.y) < (detail ? 15 : 20))) continue;
      labels.push({ node, text, width, x, y });
      break;
    }
  }
  return labels;
}
