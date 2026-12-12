#!/usr/bin/env node
/**
 * W07-04: the Skills tree fixtures, seeded and byte-identical run to run.
 *
 *   node tests/fixtures/skills/make-skills-fixtures.mjs           # writes the three files
 *   node tests/fixtures/skills/make-skills-fixtures.mjs --check   # fails if a file would change
 *
 * Each file is `{ payload, timeline }`: `payload` is a `GET /graph?view=skills`
 * body as M08's Go builder shapes it (the core, departments, agents, one
 * skill node per skill per sector with `depth`, an Unassigned sector, the
 * pillar, member_of, uses_skill and depends_on edges, `meta.domains`), and
 * `timeline` a `GET /skills/timeline` body with `appeared_at` spread over 18
 * months (some imported, so approximate, and a few archived).
 *
 * - skills-tree-79: 79 skills in the 9 domains of the GladOS capture
 *   (research/v2/captures/gladOS/skills.png), with its counts.
 * - skills-tree-200: 200 skills in 11 domains.
 * - skills-tree-400: 400 skills, one domain holding 300 (W07-02), 30 agents.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const NOW = '2026-11-20T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const MONTH = 30.4375 * 24 * 3600 * 1000;
const SPAN = 18 * MONTH;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VERBS = ['write', 'plan', 'review', 'draft', 'audit', 'map', 'score', 'tag', 'sort', 'brief', 'check', 'build', 'trim', 'shape', 'pitch', 'track', 'sum', 'clean', 'test', 'tune'];
const NOUNS = {
  'Client work': ['onboarding', 'kickoff', 'handover', 'scope', 'status', 'renewal', 'feedback', 'invoice-chase'],
  Content: ['hook', 'script', 'reel', 'caption', 'thumbnail', 'title', 'outline', 'b-roll', 'cutdown', 'carousel', 'newsletter', 'idea', 'trend', 'storyboard'],
  Design: ['palette', 'deck', 'banner', 'layout', 'icon', 'mockup'],
  Engineering: ['migration', 'pull-request', 'release', 'test-plan', 'bug', 'schema', 'deploy', 'api', 'refactor'],
  Finance: ['ledger', 'forecast', 'expense', 'payout', 'tax-note', 'budget'],
  'Operating system': ['inbox', 'calendar', 'weekly-review', 'handoff', 'checklist', 'sop', 'standup', 'retro'],
  Revenue: ['lead', 'offer', 'follow-up', 'proposal', 'pipeline', 'sponsor', 'close-note'],
  Voice: ['tone', 'phrasing', 'sign-off', 'reply'],
  General: ['note', 'summary', 'lookup', 'reminder', 'link', 'digest'],
  Sales: ['call-prep', 'objection', 'demo', 'quote', 'crm-note'],
  Research: ['source', 'competitor', 'market', 'interview', 'survey'],
  Community: ['welcome', 'thread', 'moderation', 'event', 'poll'],
  Support: ['ticket', 'macro', 'refund', 'faq', 'escalation'],
};
const GROUPS = {
  'Client work': ['Delivery', 'Accounts'],
  Content: ['Scripts', 'Reels', 'Thumbnails', 'Captions', 'Research'],
  Design: ['Brand', 'Slides'],
  Engineering: ['Code', 'Release', 'Data'],
  Finance: ['Books', 'Planning'],
  'Operating system': ['Routines', 'Inbox', 'Planning'],
  Revenue: ['Pipeline', 'Offers'],
  Voice: ['Style'],
  General: ['Uncategorised', 'Utilities'],
  Sales: ['Calls', 'Quotes'],
  Research: ['Market', 'Interviews'],
  Community: ['Members', 'Events'],
  Support: ['Tickets', 'Help'],
};

/** Exact domain counts per fixture. */
const PLANS = {
  79: { seed: 79, domains: { Content: 26, Engineering: 11, 'Operating system': 10, 'Client work': 7, Revenue: 7, General: 6, Finance: 5, Design: 4, Voice: 3 }, depts: 6, agents: 20 },
  200: { seed: 200, domains: { Content: 48, Engineering: 30, 'Operating system': 22, Revenue: 20, 'Client work': 16, Sales: 15, Research: 13, Finance: 11, Design: 10, Voice: 8, General: 7 }, depts: 7, agents: 30 },
  400: { seed: 400, domains: { Content: 300, Engineering: 20, 'Operating system': 14, Revenue: 13, 'Client work': 12, Sales: 11, Research: 10, Finance: 8, Design: 7, General: 5 }, depts: 8, agents: 30 },
};
const DEPTS = ['Content', 'Revenue', 'Operations', 'Engineering', 'Finance', 'People', 'Research', 'Community'];
const AGENT_NAMES = ['Scout', 'Quill', 'Ledger', 'Atlas', 'Echo', 'Forge', 'Harbor', 'Iris', 'Juno', 'Kestrel', 'Lumen', 'Mason', 'Nova', 'Orbit', 'Pike', 'Quarry', 'Rook', 'Sable', 'Tally', 'Umber', 'Vale', 'Wren', 'Yarrow', 'Zephyr', 'Birch', 'Cobalt', 'Delta', 'Ember', 'Flint', 'Grove'];

const uuid = (r, tag) => {
  const h = (n) => Math.floor(r() * 16 ** n).toString(16).padStart(n, '0');
  return `${h(8)}-${h(4)}-4${h(3)}-a${h(3)}-${tag}${h(12 - tag.length)}`;
};
const iso = (ms) => new Date(Math.round(ms / 1000) * 1000).toISOString();

function build(total) {
  const plan = PLANS[total];
  const r = rng(plan.seed);
  const pick = (a) => a[Math.floor(r() * a.length)];

  // Skills, domain by domain, groups weighted toward the first.
  const skills = [];
  const used = new Set();
  for (const [domain, count] of Object.entries(plan.domains)) {
    const groups = GROUPS[domain];
    for (let i = 0; i < count; i++) {
      const g = groups[Math.min(groups.length - 1, Math.floor(Math.pow(r(), 1.6) * groups.length))];
      let slug;
      for (let tries = 0; ; tries++) {
        slug = `${pick(VERBS)}-${pick(NOUNS[domain])}`;
        if (tries > 6) slug = `${slug}-${i + 1}`;
        if (!used.has(slug)) break;
      }
      used.add(slug);
      const name = slug.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
      skills.push({ id: uuid(r, '5'), slug, name, domain, group: g, status: r() < 0.08 ? 'draft' : 'live', runs: Math.floor(Math.pow(r(), 2) * 60), deps: [] });
    }
  }
  // builds_on: about 15% build on an earlier skill of the same domain.
  skills.forEach((s, i) => {
    if (r() < 0.15) {
      const same = skills.slice(0, i).filter((x) => x.domain === s.domain);
      if (same.length) s.deps.push(pick(same).slug);
    }
  });

  // Departments and agents (two support agents with no department).
  const depts = DEPTS.slice(0, plan.depts).map((name, i) => ({ id: uuid(r, 'd'), name, slug: name.toLowerCase(), position: i, colour: `chart-${(i % 6) + 1}` }));
  const agents = AGENT_NAMES.slice(0, plan.agents).map((name, i) => ({ id: uuid(r, 'a'), name, slug: name.toLowerCase(), dept: i < plan.agents - 2 ? depts[i % depts.length] : null }));
  // Links: about 85% of skills, 1 to 3 agents, skewed so a few agents hold many skills.
  const links = [];
  for (const s of skills) {
    if (r() < 0.15) continue;
    const n = 1 + Math.floor(Math.pow(r(), 3) * 3);
    const chosen = new Set();
    for (let k = 0; k < n; k++) chosen.add(agents[Math.floor(Math.pow(r(), 1.8) * agents.length)].id);
    for (const a of chosen) links.push([a, s.slug]);
  }

  // Timeline: appeared over 18 months; about 30% imported (approximate file times); a few archived.
  const items = skills.map((s) => {
    const t = NOW_MS - SPAN + Math.pow(r(), 0.8) * SPAN;
    return { s, t, approx: r() < 0.3 };
  });
  const archived = [];
  for (let i = 0; i < Math.max(2, Math.round(total * 0.03)); i++) {
    const domain = pick(Object.keys(plan.domains));
    const t = NOW_MS - SPAN + r() * SPAN * 0.7;
    archived.push({ slug: `old-${pick(NOUNS[domain])}-${i + 1}`, name: `Old ${pick(NOUNS[domain])} ${i + 1}`, domain, group: pick(GROUPS[domain]), t, end: t + (0.2 + r() * 0.5) * (NOW_MS - t), approx: false });
  }
  const timelineItems = [
    ...items.map(({ s, t, approx }) => ({ slug: s.slug, name: s.name, domain: s.domain, group: s.group, appeared_at: iso(t), approx, archived_at: null })),
    ...archived.map((a) => ({ slug: a.slug, name: a.name, domain: a.domain, group: a.group, appeared_at: iso(a.t), approx: a.approx, archived_at: iso(a.end) })),
  ].sort((a, b) => (a.appeared_at < b.appeared_at ? -1 : a.appeared_at > b.appeared_at ? 1 : a.slug < b.slug ? -1 : 1));
  const appeared = new Map(items.map(({ s, t, approx }) => [s.slug, { at: iso(t), approx }]));

  // The view=skills payload, as M08's builder shapes it.
  const bySlug = new Map(skills.map((s) => [s.slug, s]));
  const nodes = [{ id: 'core', kind: 'core', label: 'Skills', ring: 0, status: 'idle', data: { skills: skills.length } }];
  const edges = [];
  const agentsBy = new Map();
  const usedBy = new Map();
  for (const [a, slug] of links) {
    agentsBy.set(a, [...(agentsBy.get(a) ?? []), slug]);
    usedBy.set(slug, [...(usedBy.get(slug) ?? []), a]);
  }
  const sectors = [...depts.map((d) => ({ key: d.id, dept: d })), { key: 'support', dept: null }];
  const placed = new Set();
  const skillData = (s, sector, dept, depth, ub) => ({
    skill_id: s.id,
    slug: s.slug,
    name: s.name,
    description: `${s.name} for the ${s.domain.toLowerCase()} work: what to read first, the steps, and what done looks like.`,
    domain: s.domain,
    group_name: s.group,
    group: `${s.domain}/${s.group}`,
    status: s.status,
    version: s.id.replace(/-/g, '').slice(0, 12),
    agents_count: (usedBy.get(s.slug) ?? []).length,
    runs_30d: s.runs,
    last_run_at: s.runs ? iso(NOW_MS - (s.runs % 9) * 86400000) : null,
    oe_state: 'indexed',
    depth,
    sector,
    ...(dept ? { department_id: dept.id } : {}),
    used_by: ub,
    builds_on: [...s.deps].sort(),
    appeared_at: appeared.get(s.slug).at,
    approx: appeared.get(s.slug).approx,
  });
  for (const sec of sectors) {
    const secAgents = agents.filter((a) => (sec.dept ? a.dept?.id === sec.dept.id : !a.dept));
    if (!secAgents.length) continue;
    const parent = sec.dept ? `department:${sec.dept.id}` : null;
    if (sec.dept) {
      nodes.push({ id: parent, kind: 'department', label: sec.dept.name, ring: 1, status: 'idle', data: { department_id: sec.dept.id, slug: sec.dept.slug, tagline: '', colour_token: sec.dept.colour, position: sec.dept.position, agents: secAgents.length, sector: sec.key } });
      edges.push({ source: 'core', target: parent, kind: 'pillar' });
    }
    const depth = new Map();
    const ubSec = new Map();
    for (const a of secAgents) {
      const aid = `agent:${a.id}`;
      const slugs = agentsBy.get(a.id) ?? [];
      nodes.push({ id: aid, kind: 'agent', label: a.name, parent_id: parent, ring: 1, status: 'idle', data: { agent_id: a.id, slug: a.slug, role: 'worker', tier: 'worker', department_id: sec.dept?.id ?? null, support: !sec.dept, sector: sec.key, state: 'active', builtin_key: null, skills: slugs, skill_pins: slugs.map((slug) => ({ slug, pinned_sha: null })) } });
      if (parent) edges.push({ source: aid, target: parent, kind: 'member_of' });
      for (const slug of slugs) {
        depth.set(slug, 0);
        ubSec.set(slug, [...(ubSec.get(slug) ?? []), aid]);
      }
    }
    const q = [...depth.keys()];
    while (q.length) {
      const slug = q.shift();
      for (const b of bySlug.get(slug).deps) {
        if (!depth.has(b) || depth.get(slug) + 1 < depth.get(b)) {
          depth.set(b, depth.get(slug) + 1);
          q.push(b);
        }
      }
    }
    const slugs = [...depth.keys()].sort();
    for (const slug of slugs) {
      const s = bySlug.get(slug);
      placed.add(slug);
      const id = `skill:${slug}@${sec.key}`;
      const d = depth.get(slug);
      nodes.push({ id, kind: 'skill', label: s.name, parent_id: parent, ring: 2 + Math.min(d, 2), status: s.status, data: skillData(s, sec.key, sec.dept, d, ubSec.get(slug) ?? []) });
      for (const a of ubSec.get(slug) ?? []) edges.push({ source: a, target: id, kind: 'uses_skill' });
    }
    for (const slug of slugs) for (const b of bySlug.get(slug).deps) if (depth.has(b)) edges.push({ source: `skill:${slug}@${sec.key}`, target: `skill:${b}@${sec.key}`, kind: 'depends_on' });
  }
  const rest = skills.filter((s) => !placed.has(s.slug)).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  for (const s of rest) nodes.push({ id: `skill:${s.slug}@unassigned`, kind: 'skill', label: s.name, parent_id: null, ring: 2, status: s.status, data: skillData(s, 'unassigned', null, 0, []) });
  for (const s of rest) for (const b of s.deps) if (rest.some((x) => x.slug === b)) edges.push({ source: `skill:${s.slug}@unassigned`, target: `skill:${b}@unassigned`, kind: 'depends_on' });

  // meta.domains: each skill once; domains and groups by count, then name.
  const dm = new Map();
  for (const s of skills) {
    const d = dm.get(s.domain) ?? new Map();
    d.set(s.group, (d.get(s.group) ?? 0) + 1);
    dm.set(s.domain, d);
  }
  const byCount = (a, b) => b.count - a.count || (a.name < b.name ? -1 : 1);
  const domains = [...dm.entries()]
    .map(([name, g]) => ({ name, count: [...g.values()].reduce((x, y) => x + y, 0), groups: [...g.entries()].map(([gn, c]) => ({ name: gn, count: c })).sort(byCount) }))
    .sort(byCount);
  const linked = skills.filter((s) => (usedBy.get(s.slug) ?? []).length > 0).length;
  const payload = {
    nodes,
    edges,
    meta: {
      view: 'skills',
      built_at: NOW,
      content_key: `skills-tree-${total}`,
      oe: { state: 'live', age_s: 30, captured_at: null, keyword_only: false, degraded: [], warnings: [] },
      counts: { nodes: nodes.length, edges: edges.length },
      caps_hit: { contexts: false, edges: false, entities: false },
      stats: { skills: skills.length, linked, unused: skills.length - linked, drafts: skills.filter((s) => s.status === 'draft').length, runs_30d: skills.reduce((t, s) => t + s.runs, 0), brain_skills: skills.length },
      domains,
    },
  };
  const timeline = { items: timelineItems, first_at: timelineItems[0]?.appeared_at ?? null, now: NOW, truncated: false };
  return { payload, timeline };
}

const check = process.argv.includes('--check');
let bad = 0;
for (const total of [79, 200, 400]) {
  const file = join(here, `skills-tree-${total}.json`);
  const text = `${JSON.stringify(build(total))}\n`;
  if (check) {
    let cur;
    try {
      cur = readFileSync(file, 'utf8');
    } catch {
      cur = '';
    }
    if (cur !== text) {
      console.error(`${file} is out of date`);
      bad++;
    }
  } else {
    writeFileSync(file, text);
    console.log(`wrote ${file} (${text.length} bytes)`);
  }
}
if (bad) process.exit(1);

