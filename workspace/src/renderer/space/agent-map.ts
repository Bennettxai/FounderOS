import { latestPerAgent, oneLine } from '../../shared/activity';
import { buildOrg, flattenNodes } from '../../shared/org';
import type { OptimalMapResult } from '../../shared/optimal-map';
import type { OkOrg } from './tiles/AgentsBoard';

const atlasColors = ['#96b3d2', '#99b8ad', '#c6b69d', '#a9b3c6', '#94b7bd', '#b5bfaa', '#bfaea9', '#b2adbf', '#a3bac8', '#93b0ac'];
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
      return { ...agent, event, recent: !stale && age >= 0 && age < ACTIVE_ORG_MS,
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

// Both shapes use identical path commands. Chromium interpolates the existing SVG paths in either direction.
export function arm(angle: number, index: number, count: number, open: boolean, span = 24) {
  const t = count > 1 ? (2 * index / (count - 1) - 1) : 0;
  const a = angle + t * (span - 3);
  const inner = count > 3 && index % 2 === 1;
  const start = open ? { x: 540, y: 549 } : orbitPoint(63, a);
  const head = open ? { x: 540 + t * 264, y: 365 + t*t * 102 } : orbitPoint(inner ? 103 : 144, a);
  const knee = open ? { x: 540 + t * 402, y: 244 + t*t * 139 } : orbitPoint(188, a);
  const tip = open ? { x: 540 + t * 452, y: 114 + t*t * 199 } : orbitPoint(index % 3 === 1 ? 255 : 235, a + (inner ? -2 : 2));
  const control = open ? { x: knee.x, y: head.y - 16 } : orbitPoint(172, a);
  const path = 'M' + pair(start) + 'L' + pair(head) + 'Q' + pair(control) + ' ' + pair(knee) + 'L' + pair(tip);
  return { head, knee, tip, path };
}

type Workspaces = Extract<OptimalMapResult, { ok: true }>['workspaces'];

type Area = Point & { w: number; h: number };

// Soften the rectangular partition without moving any point outside the map.
function relief(x: number, y: number) {
  const u = (x - 540) / 510, v = (y - 320) / 290;
  return {
    x: x - 60 * u * v * v + (1 - u*u) * (42 * Math.sin(y*.014) + 17 * Math.cos((x-y)*.023)),
    y: y - 46 * v * u * u + (1 - v*v) * (26 * Math.sin(x*.013) + 11 * Math.sin((x+y)*.031)),
  };
}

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
  const groups = workspace ? all.filter(w => w.name === workspace) : all;
  let nodes = groups.flatMap((w, i) => {
    const color = atlasColors[all.indexOf(w) % atlasColors.length]!;
    const side = i % 2 ? -1 : 1;
    const columns = Math.floor((groups.length + (side < 0 ? 0 : -1)) / 2);
    const cx = i ? 540 + side * 382 : 540;
    const cy = i ? 64 + 512 * (Math.floor((i - 1) / 2) + .5) / columns : 320;
    return [...w.nodes].sort((a,b) => a.id.localeCompare(b.id)).map((node, j) => {
      const r = Math.sqrt(j / w.nodes.length) * (i ? 112 : 247);
      return { ...node, workspace: w.name, origin: w.source, color, cx, cy, degree: 0, inbound: 0,
        z: 72 * Math.sin(j * 52.19),
        x: cx + 1.32 * r * Math.cos(j * 2.4), y: cy + r * Math.sin(j * 2.4) };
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
  const dense = !center && (nodes.length > 160 || groups.some(g => new Set(g.nodes.map(n => n.folder)).size > 1));
  if (dense) {
    regions(groups, { x: 30, y: 30, w: 1020, h: 580 }, (ws, area) => {
      const folders = new Map<string, typeof nodes>();
      for (const node of ws.nodes) {
        const members = folders.get(node.folder) ?? [];
        members.push(byId.get(node.id)!);
        folders.set(node.folder, members);
      }
      const topics = [...folders].map(([name, nodes]) => ({name, nodes}))
        .sort((a,b) => b.nodes.length - a.nodes.length || a.name.localeCompare(b.name));
      regions(topics, area, (topic, box) => {
        const x = box.x + box.w / 2, y = box.y + box.h / 2;
        const rx = box.w * .48, ry = box.h * .48;
        const z = 56 * Math.sin(x * .09 + y * .13);
        const members = topic.nodes.sort((a,b) => b.degree - a.degree || a.id.localeCompare(b.id));
        clouds.push({ ...relief(x, y), z, rx, ry, workspace: ws.name, name: topic.name, count: members.length, color: members[0]!.color });
        members.forEach((n, i) => {
          const angle = i * 2.39996 + z;
          const radius = Math.sqrt(i / members.length) * (.72 + .15 * Math.sin(3 * angle + z) + .08 * Math.sin(7 * angle) + .09 * Math.sin(i * 13.7));
          n.cx = area.x + area.w / 2;
          n.cy = area.y + area.h / 2;
          const p = relief(x + rx * radius * Math.cos(angle), y + ry * radius * Math.sin(angle));
          n.x = p.x;
          n.y = p.y;
          n.z = z + Math.min(110, Math.sqrt(rx * ry)) * Math.cos(i * 41.2) * (1 - radius * .63);
        });
      });
    });
  }
  // Pairwise relaxation is for small, single-topic maps only.
  for (let step = 0; !center && !dense && step < 34; step++) {
    for (const { source: a, target: b } of edges) {
      const dx = (b.x - a.x) * .0017, dy = (b.y - a.y) * .0017;
      a.x += dx; b.x -= dx; a.y += dy; b.y -= dy;
    }
    for (const [i,a] of nodes.entries()) {
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j]!;
        if (a.cx !== b.cx || a.cy !== b.cy) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const strength = 55 / Math.max(90, dx * dx + dy * dy);
        a.x -= strength * dx; b.x += strength * dx;
        a.y -= strength * dy; b.y += strength * dy;
      }
    }
    for (const p of nodes) {
      p.x += .032 * (p.cx - p.x);
      p.y += .045 * (p.cy - p.y);
    }
  }
  // Fit each neighborhood as a whole. Clamping single points leaves a line of nodes against the window.
  for (const [i,group] of (center || dense ? [] : groups).entries()) {
    const members = group.nodes.map(n => byId.get(n.id)!);
    if (groups.length === 1 && members.length <= 9) {
      members.sort((a,b) => b.degree - a.degree || a.id.localeCompare(b.id)).forEach((n, j) => {
        const angle = (j - 1) * 2 * Math.PI / Math.max(1, members.length - 1) - Math.PI / 4;
        n.x = members.length === 2 ? 340 + j * 400 : 540 + (j ? Math.cos(angle) * 392 : 0);
        n.y = 320 + (j && members.length > 2 ? Math.sin(angle) * 212 : 0);
      });
      continue;
    }
    if (groups.length === 1) {
      for (const axis of ['x', 'y'] as const) {
        const values = members.map(n => n[axis]);
        const lo = Math.min(...values), hi = Math.max(...values);
        const center = axis === 'x' ? 540 : 320;
        for (const p of members) p[axis] = center + (p[axis] - (hi + lo)/2) * center * 1.55 / Math.max(1, hi - lo);
      }
      continue;
    }
    const rx = i ? 104 : 260;
    const ry = i ? Math.min(100, 192 / Math.floor(groups.length / 2)) : 239;
    const size = Math.max(1, ...members.map(n => Math.hypot((n.x - n.cx) / rx, (n.y - n.cy) / ry)));
    for (const p of members) {
      p.x = p.cx + (p.x - p.cx) / size;
      p.y = p.cy + (p.y - p.cy) / size;
    }
  }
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
  const clusters = center || groups.length < 2 ? [] : groups.map(g => {
    const first = byId.get(g.nodes[0]!.id)!;
    const y = Math.min(...g.nodes.map(n => byId.get(n.id)!.y)) - 40;
    return { name: g.name, color: first.color, x: first.cx, y: Math.max(18,y) };
  });
  const ranked = [...nodes].sort((a,b) => Number(b === center) - Number(a === center) || b.degree - a.degree);
  return { nodes, edges, overview, clusters, clouds,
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
