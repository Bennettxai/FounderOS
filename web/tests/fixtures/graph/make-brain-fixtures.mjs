// Builds the W06 Brain fixtures (spec/v2/workstreams/W06-brain.md W06-02):
//
// - brain-230.json: the 2.0 knowledge-230 business (six departments, the same
//   names, taglines and agent counts) as a `view=brain` payload.
// - brain-530.json: the rest set: 8 departments with the rest caps applied
//   (6 agents, 4 skills per agent, 24 canopy files each), the core
//   constellation (topology folders plus core-placed files, at most 96 dots)
//   and two support agents.
// - brain-1000.json: the core dive, a `view=brain_core` payload: 12 topology
//   folders and 988 pages with 1,500 related and cites links.
//
// Deterministic: one seeded generator per file, no clock, no Math.random. Two
// runs write byte-identical files. Department ids are derived from the
// department's name, so the three files agree on them (the spike draws the
// 530 org layer under the 1,000-page dive). Run `node make-brain-fixtures.mjs`
// from any folder to rewrite the JSON.
//
// Usage: node make-brain-fixtures.mjs [outDir]
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function rng(seed) {
  // Mulberry32, seeded per fixture.
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32 bit, for ids derived from names. */
function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const hex = (n, w) => n.toString(16).padStart(w, '0');
/** A stable uuid for a name within a namespace. */
const uuidOf = (ns, name) => `${hex(fnv(ns), 8)}-0000-4000-8000-${hex(fnv(`${ns}/${name}`), 8)}${hex(fnv(name) & 0xffff, 4)}`;

const DEPARTMENTS = [
  { name: 'Sales', tagline: 'Pipeline and closing', colour: 'chart-1' },
  { name: 'Finance', tagline: 'Books, billing and cash', colour: 'chart-2' },
  { name: 'Clients', tagline: 'Delivery and retention', colour: 'chart-3' },
  { name: 'Marketing', tagline: 'Audience and demand', colour: 'chart-4' },
  { name: 'Tech', tagline: 'Product and systems', colour: 'chart-5' },
  { name: 'Communications', tagline: 'Inbox, calls and posts', colour: 'chart-6' },
  // The seventh and eighth departments carry no colour token, so the graph
  // falls back to --kg-dept-7 and -8 (--chart-7 and --chart-8, L-W06-2).
  { name: 'Operations', tagline: 'Process and suppliers', colour: null },
  { name: 'People', tagline: 'Hiring and the team', colour: null },
];
const ROLES = ['Researcher', 'Writer', 'Analyst', 'Scheduler', 'Reviewer', 'Operator', 'Planner', 'Editor'];
const STATUSES = ['idle', 'idle', 'idle', 'running', 'needs_setup', 'error', 'paused'];
const SKILL_VERBS = ['Draft', 'Review', 'Summarise', 'Score', 'Plan', 'Reconcile', 'Route', 'Follow up', 'Brief', 'Check', 'Forecast', 'Tag'];
const deptId = (name) => uuidOf('department', name);
const deptNode = (name) => `department:${deptId(name)}`;
const dayIso = (rand) => `2026-11-${String(1 + Math.floor(rand() * 23)).padStart(2, '0')}T${String(8 + Math.floor(rand() * 10)).padStart(2, '0')}:00:00Z`;

function payload(view, key, nodes, edges, extraMeta) {
  const counts = {};
  for (const n of nodes) counts[n.kind] = (counts[n.kind] ?? 0) + 1;
  return {
    nodes,
    edges,
    meta: {
      view,
      built_at: '2026-11-24T10:00:00Z',
      content_key: key,
      oe: { state: 'live', age_s: 12, captured_at: '2026-11-24T09:59:48Z', keyword_only: false, degraded: [], warnings: [], error: null },
      counts,
      caps_hit: { contexts: false, edges: false, entities: false },
      stats: { signals: counts.knowledge_page ?? 0, contexts: counts.knowledge_page ?? 0, entities: 0, edges: edges.filter((e) => e.kind === 'related' || e.kind === 'cites').length, memories: 0, claims_pending: 3 },
      ...extraMeta,
    },
  };
}

/**
 * A `view=brain` rest set.
 * depts: [{ agents (drawn, at most 6), agentsTotal (the true count, default agents), skills: per-agent skill counts, files (canopy count), filesTotal }]
 */
function brainView({ seed, key, depts, target, coreFolders }) {
  const rand = rng(seed);
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const nodes = [];
  const edges = [];
  const add = (n) => (nodes.push(n), n);
  const link = (source, target, kind) => edges.push({ source, target, kind });

  add({ id: 'core', kind: 'core', label: 'Brain', ring: 0, status: 'live', data: {} });
  const folders = [];
  const metaDepts = [];

  depts.forEach((spec, position) => {
    const d = DEPARTMENTS[position];
    const id = deptId(d.name);
    const dn = deptNode(d.name);
    const agents = [];
    for (let i = 0; i < spec.agents; i++) {
      const role = ROLES[(position * 3 + i) % ROLES.length];
      const label = `${d.name} ${role}${i >= ROLES.length ? ` ${i + 1}` : ''}`;
      agents.push({ id: `agent:${uuidOf('agent', label)}`, label, slug: slugify(label), tier: i === 0 ? 'lead' : i % 3 === 1 ? 'specialist' : 'worker' });
    }
    // BrainDepartmentData: the server sends at most 6 agents and the true count, so "+N" is agents - agents_shown.
    add({ id: dn, kind: 'department', label: d.name, ring: 1, status: 'idle', data: { department_id: id, slug: slugify(d.name), tagline: d.tagline, colour_token: d.colour, position, lead_agent_id: agents[0]?.id ?? null, agents: spec.agentsTotal ?? spec.agents, agents_shown: spec.agents } });
    link('core', dn, 'pillar');
    for (const a of agents) {
      add({
        id: a.id,
        kind: 'agent',
        label: a.label,
        parent_id: dn,
        ring: 2,
        status: pick(STATUSES),
        data: { slug: a.slug, role: a.label.split(' ').slice(1).join(' '), tier: a.tier, lead: a.tier === 'lead', department_id: id, model: a.tier === 'lead' ? 'claude-opus-5-5' : 'claude-sonnet-5-5' },
      });
      link(a.id, dn, 'member_of');
    }
    // Skills: each agent's own, a few shared with the next agent (a shared
    // skill is one node, drawn once at its primary owner).
    let sk = 0;
    agents.forEach((a, i) => {
      const n = spec.skills[i % spec.skills.length];
      for (let k = 0; k < n; k++) {
        const verb = SKILL_VERBS[(position * 5 + i * 3 + k) % SKILL_VERBS.length];
        const slug = `${slugify(d.name)}-${slugify(verb)}-${++sk}`;
        const sid = `skill:${slug}`;
        const draft = rand() < 0.08;
        add({ id: sid, kind: 'skill', label: `${verb} ${d.name.toLowerCase()} ${sk}`, parent_id: dn, ring: 3, status: draft ? 'draft' : 'idle', data: { slug, department_id: id, draft, used_by: [a.id] } });
        link(a.id, sid, 'uses_skill');
        // Shared with the next agent; the owner stays primary (first by slug), so no agent passes 4.
        const next = agents[(i + 1) % agents.length];
        if (agents.length > 1 && rand() < 0.2 && next.slug > a.slug) link(next.id, sid, 'uses_skill');
      }
    });
    // The department's topology folder (its mapped OE node) and its files.
    const folder = { id: `kf:${slugify(d.name)}`, slug: slugify(d.name), name: d.name, dept: id, pages: [] };
    folders.push(folder);
    for (let i = 0; i < spec.filesTotal; i++) folder.pages.push({ id: `kp:${folder.slug}-${String(i + 1).padStart(4, '0')}`, degree: Math.floor(rand() * rand() * 14), modified: dayIso(rand) });
    // Most-linked first (degree, then modified_at, then id): D18.
    folder.pages.sort((a, b) => b.degree - a.degree || (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0) || (a.id < b.id ? -1 : 1));
    folder.pages.forEach((p, i) => (p.placement = i < spec.files ? 'canopy' : 'core'));
    metaDepts.push({ id, oe_node: folder.slug, mapping: 'name', files_total: spec.filesTotal, files_shown: Math.min(spec.files, spec.filesTotal) });
  });

  // Unmapped folders: their files only ever live in the core.
  for (const [slug, name, count] of coreFolders) {
    const folder = { id: `kf:${slug}`, slug, name, dept: null, pages: [] };
    for (let i = 0; i < count; i++) folder.pages.push({ id: `kp:${slug}-${String(i + 1).padStart(4, '0')}`, degree: Math.floor(rand() * 6), modified: dayIso(rand), placement: 'core' });
    folders.push(folder);
  }

  // Support agents: no department.
  for (const label of ['Conductor', 'Studio agent']) {
    add({ id: `agent:${uuidOf('support', label)}`, kind: 'agent', label, parent_id: null, ring: 0, status: 'idle', data: { slug: slugify(label), tier: 'lead', support: true, department_id: null } });
  }

  for (const f of folders) {
    const total = f.pages.length;
    add({ id: f.id, kind: 'knowledge_folder', label: f.name, parent_id: null, ring: null, status: 'live', data: { slug: f.slug, context_count: total, department_id: f.dept } });
  }
  // Pages: every canopy file, then core files until the node count is exact.
  const fixed = nodes.length + folders.reduce((s, f) => s + f.pages.filter((p) => p.placement === 'canopy').length, 0);
  let coreBudget = target - fixed;
  if (coreBudget < 0) throw new Error(`${key}: ${fixed} nodes before the core files, over ${target}`);
  const corePages = folders.flatMap((f) => f.pages.filter((p) => p.placement === 'core').map((p) => ({ f, p })));
  corePages.sort((a, b) => b.p.degree - a.p.degree || (a.p.id < b.p.id ? -1 : 1));
  const keepCore = new Set(corePages.slice(0, coreBudget).map((x) => x.p.id));
  if (keepCore.size < coreBudget) throw new Error(`${key}: only ${keepCore.size} core files for a budget of ${coreBudget}`);
  for (const f of folders) {
    for (const p of f.pages) {
      if (p.placement === 'core' && !keepCore.has(p.id)) continue;
      const title = `${f.name} note ${p.id.slice(-4)}`;
      add({
        id: p.id,
        kind: 'knowledge_page',
        label: title,
        parent_id: f.id,
        ring: null,
        status: 'live',
        data: { title, uri: `optimal://${f.slug}/${p.id.slice(3)}.md`, degree: p.degree, modified_at: p.modified, department_id: f.dept, placement: p.placement },
      });
      link(p.id, f.id, 'member_of');
    }
  }
  // Skills read their department's folder (drawn only on hover).
  for (const n of nodes) {
    if (n.kind !== 'skill') continue;
    const f = folders.find((x) => x.dept === n.data.department_id);
    if (f) link(n.id, f.id, 'reads');
  }
  coreBudget = nodes.filter((n) => n.kind === 'knowledge_folder' || (n.kind === 'knowledge_page' && n.data.placement === 'core')).length;
  const pagesTotal = folders.reduce((s, f) => s + f.pages.length, 0);
  return payload('brain', key, nodes, edges, {
    departments: metaDepts,
    caps: { agents_per_department: 6, skills_per_agent: 4, files_per_department: 24 },
    core: { pages_total: pagesTotal, pages_in_core: pagesTotal - nodes.filter((n) => n.data?.placement === 'canopy').length, dots_at_rest: coreBudget },
    empty_departments: [],
  });
}

/** A `view=brain_core` dive: folders plus pages, exactly `pages` pages and `links` related/cites edges. */
function brainCore({ seed, key, folders: folderSpec, pages, links }) {
  const rand = rng(seed);
  const nodes = [];
  const edges = [];
  const folders = folderSpec.map(([slug, name, weight, dept]) => ({ id: `kf:${slug}`, slug, name, weight, dept: dept ? deptId(dept) : null, pages: [] }));
  const totalW = folders.reduce((s, f) => s + f.weight, 0);
  let left = pages;
  folders.forEach((f, i) => {
    const n = i === folders.length - 1 ? left : Math.round((pages * f.weight) / totalW);
    left -= n;
    for (let k = 0; k < n; k++) f.pages.push(`kp:${f.slug}-${String(k + 1).padStart(4, '0')}`);
  });
  const all = folders.flatMap((f) => f.pages.map((id) => ({ id, f })));
  const degree = new Map(all.map((p) => [p.id, 0]));
  const seen = new Set();
  const tryLink = (a, b, kind) => {
    if (a === b) return false;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(k)) return false;
    seen.add(k);
    edges.push({ source: a, target: b, kind });
    degree.set(a, degree.get(a) + 1);
    degree.set(b, degree.get(b) + 1);
    return true;
  };
  // Mostly inside a folder, some across, a few hubs; until exactly `links`.
  let made = 0;
  while (made < links) {
    const a = all[Math.floor(rand() * all.length)];
    const hub = rand() < 0.15 ? all[Math.floor(rand() * 24) * 37 % all.length] : null;
    const same = rand() < 0.78;
    const pool = same ? a.f.pages : null;
    const b = hub ? hub.id : pool ? pool[Math.floor(rand() * pool.length)] : all[Math.floor(rand() * all.length)].id;
    if (tryLink(a.id, b, rand() < 0.55 ? 'related' : 'cites')) made++;
  }
  for (const f of folders) {
    nodes.push({ id: f.id, kind: 'knowledge_folder', label: f.name, parent_id: null, ring: null, status: 'live', data: { slug: f.slug, context_count: f.pages.length, department_id: f.dept } });
  }
  for (const p of all) {
    const title = `${p.f.name} note ${p.id.slice(-4)}`;
    nodes.push({
      id: p.id,
      kind: 'knowledge_page',
      label: title,
      parent_id: p.f.id,
      ring: null,
      status: 'live',
      data: { title, uri: `optimal://${p.f.slug}/${p.id.slice(3)}.md`, degree: degree.get(p.id), modified_at: dayIso(rand), department_id: p.f.dept, placement: 'core' },
    });
    edges.push({ source: p.id, target: p.f.id, kind: 'member_of' });
  }
  return payload('brain_core', key, nodes, edges, { pages_total: pages + 1240, pages_drawn: pages });
}

const files = {
  // The knowledge-230 business: Sales 6 agents and 30 files (24 canopy, 6 to
  // the core), Finance 4 and 10, Clients 5 and 12, Marketing 5 and 18, Tech 5
  // and 22, Communications 3 and 8; plus an unmapped Inbox folder.
  'brain-230.json': brainView({
    seed: 20261124,
    key: 'fixture-brain-230',
    target: 230,
    depts: [
      { agents: 6, skills: [2, 1, 3], files: 24, filesTotal: 30 },
      { agents: 4, skills: [2, 1], files: 10, filesTotal: 10 },
      { agents: 5, skills: [2, 2, 1], files: 12, filesTotal: 12 },
      { agents: 5, skills: [3, 1], files: 18, filesTotal: 18 },
      { agents: 5, skills: [2, 3, 1], files: 22, filesTotal: 22 },
      { agents: 3, skills: [2, 1], files: 8, filesTotal: 8 },
    ],
    coreFolders: [['inbox', 'Inbox', 40]],
  }),
  // The rest set: 8 x (6 agents + 24 skills + 24 files), the constellation, support.
  'brain-530.json': brainView({
    seed: 20261125,
    key: 'fixture-brain-530',
    target: 530,
    depts: DEPARTMENTS.map((_, i) => ({ agents: 6, agentsTotal: [9, 6, 7, 6, 11, 6, 8, 6][i], skills: [4], files: 24, filesTotal: [61, 30, 44, 52, 70, 27, 33, 25][i] })),
    coreFolders: [['inbox', 'Inbox', 60]],
  }),
  // The dive: 12 folders, 988 pages, 1,500 page links.
  'brain-1000.json': brainCore({
    seed: 20261126,
    key: 'fixture-brain-1000',
    pages: 988,
    links: 1500,
    folders: [
      ['sales', 'Sales', 14, 'Sales'],
      ['finance', 'Finance', 7, 'Finance'],
      ['clients', 'Clients', 10, 'Clients'],
      ['marketing', 'Marketing', 12, 'Marketing'],
      ['tech', 'Tech', 16, 'Tech'],
      ['communications', 'Communications', 6, 'Communications'],
      ['operations', 'Operations', 8, 'Operations'],
      ['people', 'People', 5, 'People'],
      ['inbox', 'Inbox', 11, null],
      ['meetings', 'Meetings', 6, null],
      ['research', 'Research', 3, null],
      ['archive', 'Archive', 2, null],
    ],
  }),
};

// An optional folder argument writes there instead (the vitest determinism check).
const outDir = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + '/') : new URL('./', import.meta.url);
for (const [name, p] of Object.entries(files)) {
  writeFileSync(new URL(name, outDir), JSON.stringify(p) + '\n');
  console.log(`${name}: ${p.nodes.length} nodes, ${p.edges.length} edges`, p.meta.counts);
}
