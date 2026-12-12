// Builds knowledge-230.json: a GraphPayload in the shape the Go knowledge view
// sends (M07 §6.3), about 110 org nodes plus 120 knowledge nodes, for the
// layout tests (§9.1) and the performance budgets (§9.2).
//
// Deterministic: no clock, no Math.random. Run `node make-knowledge-230.mjs`
// from this folder to rewrite the JSON.
import { writeFileSync } from 'node:fs';

let seed = 20261122;
function rand() {
  // Mulberry32, seeded: the same file on every run.
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
let uuidN = 0;
const uuid = () => `00000000-0000-4000-8000-${(++uuidN).toString(16).padStart(12, '0')}`;
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

const nodes = [];
const edges = [];
const add = (n) => (nodes.push(n), n);
const link = (source, target, kind) => edges.push({ source, target, kind });

add({ id: 'core', kind: 'core', label: 'Brain', ring: 0, status: 'live', data: {} });

// Departments: workers (agents, people), skills and tools per department.
const DEPTS = [
  { name: 'Sales', tagline: 'Pipeline and closing', colour: 'chart-1', agents: 6, people: 1, skills: 5, tools: 8, lead: true },
  { name: 'Finance', tagline: 'Books, billing and cash', colour: 'chart-2', agents: 4, people: 2, skills: 3, tools: 6, lead: true },
  { name: 'Clients', tagline: 'Delivery and retention', colour: 'chart-3', agents: 5, people: 1, skills: 4, tools: 7, lead: false },
  { name: 'Marketing', tagline: 'Audience and demand', colour: 'chart-4', agents: 5, people: 1, skills: 4, tools: 6, lead: true },
  { name: 'Tech', tagline: 'Product and systems', colour: 'chart-5', agents: 5, people: 2, skills: 5, tools: 9, lead: true },
  { name: 'Communications', tagline: 'Inbox, calls and posts', colour: 'chart-1', agents: 3, people: 1, skills: 3, tools: 5, lead: true },
];
const ROLES = ['Researcher', 'Writer', 'Analyst', 'Scheduler', 'Reviewer', 'Operator', 'Planner', 'Editor'];
const STATUSES = ['idle', 'idle', 'idle', 'running', 'needs_setup', 'error', 'paused'];
const TOOLS = [
  ['brain_search', 'brain', 'read'],
  ['brain_read', 'brain', 'read'],
  ['brain_ingest_text', 'brain', 'write'],
  ['connections_list', 'connections', 'read'],
  ['compute_exec', 'compute', 'write'],
  ['studio_note', 'studio', 'write'],
  ['usage_summary', 'usage', 'read'],
  ['settings_get_profile', 'settings', 'read'],
  ['agents_delegate', 'agents', 'write'],
  ['funnel_leads', 'funnel', 'read'],
  ['lab_breakouts', 'contentlab', 'read'],
  ['gmail_send', 'connections', 'send'],
];
const SKILL_GROUPS = ['Sales/Outreach', 'Finance/Books', 'Clients/Delivery', 'Marketing/Content', 'Tech/Systems', 'Comms/Inbox'];
const PEOPLE = ['Ada Founder', 'Grace Hopper', 'Linus Ops', 'Mia Clark', 'Dana Ruiz', 'Theo Park', 'Ivy Chen', 'Omar Haddad'];

let personN = 0;
DEPTS.forEach((d, position) => {
  const id = uuid();
  const deptNode = `department:${id}`;
  const agents = [];
  for (let i = 0; i < d.agents; i++) {
    const aid = `agent:${uuid()}`;
    const role = ROLES[(position * 3 + i) % ROLES.length];
    const label = `${d.name} ${role}`;
    agents.push({ id: aid, slug: slugify(label), label, tier: d.lead && i === 0 ? 'lead' : i % 3 === 1 ? 'specialist' : 'worker' });
  }
  const lead = agents.find((a) => a.tier === 'lead') ?? null;
  add({
    id: deptNode,
    kind: 'department',
    label: d.name,
    ring: 1,
    status: 'idle',
    data: { slug: slugify(d.name), tagline: d.tagline, colour_token: d.colour, position, lead_agent_id: lead ? lead.id : null },
  });
  link('core', deptNode, 'pillar');

  // Skills and tools first, so each agent can list what it uses.
  const skills = [];
  for (let i = 0; i < d.skills; i++) {
    const slug = `${slugify(d.name)}-skill-${i + 1}`;
    skills.push({ id: `skill:${slug}@${id}`, slug, owners: [] });
  }
  const tools = [];
  for (let i = 0; i < d.tools; i++) {
    const [name, module, cls] = TOOLS[(position * 5 + i) % TOOLS.length];
    tools.push({ id: `tool:${name}@${id}`, name, module, cls, owners: [] });
  }
  // Each skill and tool gets one to three owners, spread over the agents.
  skills.forEach((s, i) => {
    s.owners.push(agents[i % agents.length]);
    if (rand() < 0.4) s.owners.push(agents[(i + 1) % agents.length]);
  });
  tools.forEach((t, i) => {
    t.owners.push(agents[(i * 2) % agents.length]);
    if (rand() < 0.5) t.owners.push(agents[(i * 2 + 1) % agents.length]);
    if (rand() < 0.2) t.owners.push(agents[(i * 2 + 3) % agents.length]);
    t.owners = [...new Set(t.owners)];
  });
  skills.forEach((s) => (s.owners = [...new Set(s.owners)]));

  for (const a of agents) {
    add({
      id: a.id,
      kind: 'agent',
      label: a.label,
      parent_id: deptNode,
      ring: 2,
      status: pick(STATUSES),
      data: {
        slug: a.slug,
        role: a.label.split(' ').slice(1).join(' '),
        tier: a.tier,
        lead: a.tier === 'lead',
        department_id: id,
        reports_to: lead && a !== lead ? lead.id : null,
        model: a.tier === 'lead' ? 'claude-opus-5-5' : 'claude-sonnet-5-5',
        charter: `${a.label} keeps the ${d.name.toLowerCase()} work moving.`,
        instructions: `1. Read the brief.\n2. Do the ${a.label.toLowerCase()} work.\n3. Report back.`,
        tools: tools.filter((t) => t.owners.includes(a)).map((t) => t.name),
        skills: skills.filter((s) => s.owners.includes(a)).map((s) => s.slug),
        last_run_at: null,
        last_run_ok: null,
        state: 'active',
      },
    });
    link(a.id, deptNode, 'member_of');
    if (lead && a !== lead) link(a.id, lead.id, 'reports_to');
  }
  for (let i = 0; i < d.people; i++) {
    const name = PEOPLE[personN++ % PEOPLE.length];
    const uid = `user-${slugify(name)}`;
    const pid = `person:${uid}@${id}`;
    add({ id: pid, kind: 'person', label: name, parent_id: deptNode, ring: 2, status: 'idle', data: { user_id: uid, department_id: id, title: i === 0 ? 'Owner' : 'Operator', name } });
    link(pid, deptNode, 'member_of');
  }
  for (const s of skills) {
    add({
      id: s.id,
      kind: 'skill',
      label: `${d.name} skill ${s.slug.split('-').pop()}`,
      parent_id: deptNode,
      ring: 3,
      status: 'idle',
      data: { slug: s.slug, group: SKILL_GROUPS[position], used_by: s.owners.map((o) => o.id) },
    });
    for (const o of s.owners) link(o.id, s.id, 'uses_skill');
  }
  for (const t of tools) {
    add({
      id: t.id,
      kind: 'tool',
      label: t.name,
      parent_id: deptNode,
      ring: 4,
      status: t.cls === 'send' ? 'needs_setup' : 'idle',
      data: { name: t.name, module: t.module, class: t.cls, configured: t.cls !== 'send', used_by: t.owners.map((o) => o.id) },
    });
    for (const o of t.owners) link(o.id, t.id, 'uses_tool');
  }
});

// Support ring: agents with no department.
for (const [label, slug] of [
  ['Conductor', 'conductor'],
  ['Studio agent', 'studio'],
]) {
  add({
    id: `agent:${uuid()}`,
    kind: 'agent',
    label,
    parent_id: null,
    ring: 0,
    status: 'idle',
    data: { slug, role: 'Built in', tier: 'lead', lead: false, support: true, department_id: null, reports_to: null, model: 'claude-sonnet-5-5', charter: `${label} routes the work.`, instructions: '', tools: [], skills: [], last_run_at: null, last_run_ok: null, state: 'active' },
  });
}

// Knowledge: one root folder, seven child folders, 112 pages.
const FOLDERS = [
  ['company', 'Company', null, 0],
  ['sales', 'Sales', 'company', 30],
  ['finance', 'Finance', 'company', 10],
  ['clients', 'Clients', 'company', 12],
  ['marketing', 'Marketing', 'company', 18],
  ['tech', 'Tech', 'company', 22],
  ['comms', 'Communications', 'company', 8],
  ['inbox', 'Inbox', 'company', 12],
];
const pages = [];
for (const [slug, name, parent, count] of FOLDERS) {
  const fid = `kf:${slug}`;
  add({ id: fid, kind: 'knowledge_folder', label: name, parent_id: parent ? `kf:${parent}` : null, ring: null, status: 'live', data: { slug, signal_count: count } });
  for (let i = 0; i < count; i++) {
    const pid = `kp:${slug}-${String(i + 1).padStart(3, '0')}`;
    const title = `${name} note ${i + 1}`;
    const day = String(1 + ((i * 7) % 28)).padStart(2, '0');
    pages.push({ id: pid, folder: fid, slug });
    add({
      id: pid,
      kind: 'knowledge_page',
      label: title,
      parent_id: fid,
      ring: null,
      status: 'live',
      data: {
        title,
        uri: `optimal://${slug}/signals/2026-11-${day}-${slugify(title)}.md`,
        genre: pick(['note', 'transcript', 'decision', 'doc']),
        abstract: `NOTE | ${slug} | ${title}`,
        modified_at: `2026-11-${day}T10:00:00Z`,
        links: 0,
        words: 40 + Math.floor(rand() * 900),
      },
    });
    link(pid, fid, 'member_of');
  }
}
// Page links: neighbours inside a folder, a few across folders, orphans left alone.
const orphan = new Set(pages.filter((_, i) => i % 9 === 4).map((p) => p.id));
const linked = pages.filter((p) => !orphan.has(p.id));
const degree = new Map();
const seen = new Set();
const pageLink = (a, b, kind) => {
  if (a === b) return;
  const key = a < b ? `${a}|${b}` : `${b}|${a}`;
  if (seen.has(key)) return;
  seen.add(key);
  link(a, b, kind);
  degree.set(a, (degree.get(a) ?? 0) + 1);
  degree.set(b, (degree.get(b) ?? 0) + 1);
};
linked.forEach((p, i) => {
  const same = linked.filter((q) => q.folder === p.folder);
  const j = same.indexOf(p);
  if (same.length > 1) pageLink(p.id, same[(j + 1) % same.length].id, 'related');
  if (rand() < 0.45) pageLink(p.id, pick(same).id, 'cites');
  if (rand() < 0.3) pageLink(p.id, linked[(i * 13 + 5) % linked.length].id, rand() < 0.5 ? 'cites' : 'related');
  // A few hubs collect many links.
  if (j === 0) for (let k = 0; k < 4; k++) pageLink(p.id, pick(linked).id, 'related');
});
for (const n of nodes) if (n.kind === 'knowledge_page') n.data.links = degree.get(n.id) ?? 0;

// Skills read their department's folder (drawn only on hover).
for (const n of nodes) {
  if (n.kind !== 'skill') continue;
  const dept = n.data.group.split('/')[0].toLowerCase();
  const folder = FOLDERS.find(([slug]) => slug === dept || dept.startsWith(slug));
  if (folder) link(n.id, `kf:${folder[0]}`, 'reads');
}

const counts = {};
for (const n of nodes) counts[n.kind] = (counts[n.kind] ?? 0) + 1;
const payload = {
  nodes,
  edges,
  meta: {
    view: 'knowledge',
    built_at: '2026-11-22T10:00:00Z',
    content_key: 'fixture-knowledge-230',
    oe: { state: 'live', age_s: 12, captured_at: '2026-11-22T09:59:48Z', keyword_only: false, degraded: [], warnings: [], error: null },
    counts,
    caps_hit: { contexts: false, edges: false, entities: false },
    stats: { signals: 112, contexts: 112, entities: 0, edges: edges.filter((e) => e.kind === 'related' || e.kind === 'cites').length, memories: 0, claims_pending: 3 },
    empty_departments: [],
  },
};
writeFileSync(new URL('./knowledge-230.json', import.meta.url), JSON.stringify(payload, null, 1) + '\n');
console.log(`knowledge-230.json: ${nodes.length} nodes, ${edges.length} edges`, counts);
