// Builds the Instrument Brain fixtures (spec/v3/workstreams/B-brain.md B-03):
//
// - instrument-530.json: the look-dev business. 8 departments, 530 nodes
//   (skills, sources and documents) and 60 creatures (59 agents and the
//   Conductor).
// - instrument-1000.json: the perf read. 1,000 nodes and 200 creatures.
// - creatures-1000.json: the creature stress set. 1,000 creatures, no nodes.
// - docs-8169.json: the honest cap. 8,169 documents across the 8 departments
//   (about 2% unmapped); the stage resolves at most 1,000 of them as squares.
// - k6-ingest.ndjson: one real-shaped ingest of 120 uploads, as K6 events
//   (ingest.started, coalesced ingest.progress, knowledge.write per item,
//   ingest.finished), in order.
// - k6-week.ndjson: seven days of K6 events for Replay (reads, writes,
//   ingests, node.added), in time order.
//
// Deterministic: one seeded generator per file, no clock, no Math.random.
// Two runs write byte-identical files. Ids are derived from names, so the
// files agree on departments, agents and skills.
//
// Every name here is FounderOS's own. Nothing (labels, counts, groups) comes
// from the SkillTree frames studied in research/v3-canvas/06-skilltree/.
//
// Usage: node make-instrument-fixtures.mjs [outDir]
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

/** FNV-1a 32 bit: ids from names, and the creature seed (the same hash as web/src/creatures/palette.ts). */
export function fnv1a32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
const hex = (n, w) => n.toString(16).padStart(w, '0');
/** A stable uuid for a name within a namespace. */
const uuidOf = (ns, name) => `${hex(fnv1a32(ns), 8)}-0000-4000-8000-${hex(fnv1a32(`${ns}/${name}`), 8)}${hex(fnv1a32(name) & 0xffff, 4)}`;

/** The fixed "now" every age is measured from. */
export const NOW = '2026-12-10T09:00:00Z';
const NOW_MS = Date.parse(NOW);
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');

export const DEPARTMENTS = [
  { name: 'Sales', tagline: 'Pipeline and closing', colour: 'chart-1', groups: ['Prospecting', 'Qualification', 'Proposals', 'Follow-up'] },
  { name: 'Finance', tagline: 'Books, billing and cash', colour: 'chart-2', groups: ['Invoicing', 'Reconciliation', 'Forecasts'] },
  { name: 'Clients', tagline: 'Delivery and retention', colour: 'chart-3', groups: ['Onboarding', 'Delivery', 'Renewals'] },
  { name: 'Marketing', tagline: 'Audience and demand', colour: 'chart-4', groups: ['Content', 'Campaigns', 'Analytics', 'Partners'] },
  { name: 'Tech', tagline: 'Product and systems', colour: 'chart-5', groups: ['Releases', 'Monitoring', 'Data'] },
  { name: 'Communications', tagline: 'Inbox, calls and posts', colour: 'chart-6', groups: ['Inbox', 'Calls', 'Posts'] },
  // The seventh and eighth carry no colour token: the stage falls back to --kg-dept-7 and -8.
  { name: 'Operations', tagline: 'Process and suppliers', colour: null, groups: ['Process', 'Suppliers', 'Scheduling'] },
  { name: 'People', tagline: 'Hiring and the team', colour: null, groups: ['Hiring', 'Team care', 'Payroll'] },
];

const SKILLS = {
  Sales: ['Research a prospect', 'Score an inbound lead', 'Draft a proposal', 'Price a deal', 'Book a discovery call', 'Write a follow-up', 'Move a deal stage', 'Prepare a call brief', 'Check a contract', 'Recap a meeting', 'Find warm intros', 'Close-out summary', 'Qualify a reply', 'Rank open deals', 'Draft a renewal quote', 'Map a buying team'],
  Finance: ['Raise an invoice', 'Chase an unpaid invoice', 'Reconcile the bank feed', 'Categorise expenses', 'Forecast cash', 'Close the month', 'Check a refund', 'Prepare a VAT return', 'Flag an odd charge', 'Update the budget', 'Summarise spend', 'Match a receipt', 'Plan a payment run', 'Track runway'],
  Clients: ['Run a kickoff', 'Write a status update', 'Plan a delivery sprint', 'Answer a client question', 'Collect feedback', 'Prepare a renewal', 'Spot a churn risk', 'Write a case study', 'Hand over a project', 'Log a change request', 'Book a review', 'Score client health'],
  Marketing: ['Draft a newsletter', 'Plan the content week', 'Write a launch post', 'Cut a clip', 'Report on a campaign', 'Brief a partner', 'Research a keyword', 'Refresh a landing page', 'Tag a lead source', 'Plan a webinar', 'Write ad variants', 'Review brand use', 'Score an idea', 'Schedule posts', 'Track a referral'],
  Tech: ['Triage a bug', 'Write release notes', 'Review a pull request', 'Check uptime', 'Rotate a key', 'Plan a migration', 'Answer a data question', 'Draft a spec', 'Watch error rates', 'Back up a database', 'Audit access', 'Tidy a backlog', 'Load a dataset', 'Benchmark a page', 'Update a runbook', 'Patch a dependency'],
  Communications: ['Sort the inbox', 'Draft a reply', 'Summarise a thread', 'Log a call', 'Write a call recap', 'Plan a post', 'Answer a DM', 'Flag an urgent message', 'Book a callback', 'Translate a message', 'Write a holding reply', 'Archive old threads'],
  Operations: ['Map a process', 'Order supplies', 'Compare suppliers', 'Plan the week', 'Track a delivery', 'Write an SOP', 'Check stock', 'Book a contractor', 'Review a supplier', 'Fix a handover', 'Audit a checklist', 'Schedule maintenance', 'Log an incident'],
  People: ['Write a job post', 'Screen applicants', 'Book interviews', 'Prepare an offer', 'Plan onboarding', 'Run a check-in', 'Track time off', 'Prepare payroll', 'Collect references', 'Write a team update'],
};

const AGENT_NAMES = [
  'Ledger', 'Scout', 'Quill', 'Atlas', 'Relay', 'Sable', 'Harbor', 'Vesper', 'Tally', 'Pilot', 'Juniper', 'Cobalt', 'Wren', 'Signal', 'Fable', 'Rook',
  'Marlow', 'Ember', 'Tessel', 'Orbit', 'Kestrel', 'Basil', 'Cinder', 'Lumen', 'Moss', 'Parcel', 'Quarry', 'Rivet', 'Saffron', 'Thistle', 'Umber', 'Vane',
  'Willow', 'Yarrow', 'Zephyr', 'Alder', 'Briar', 'Clove', 'Dune', 'Fennel', 'Garnet', 'Hollis', 'Indigo', 'Jasper', 'Kite', 'Linden', 'Maple', 'Nimbus',
  'Onyx', 'Pebble', 'Reed', 'Slate', 'Tamsin', 'Upton', 'Velvet', 'Wicket', 'Yew', 'Zinnia', 'Arbor', 'Bramble', 'Cairn', 'Delta', 'Echo', 'Flint',
];
const agentName = (i) => (i < AGENT_NAMES.length ? AGENT_NAMES[i] : `${AGENT_NAMES[i % AGENT_NAMES.length]} ${Math.floor(i / AGENT_NAMES.length) + 1}`);

export const AGENT_STATES = ['idle', 'asleep', 'talking', 'working', 'needs_you', 'error', 'done', 'disabled'];

/** The state of agent i in a department: mostly idle, the rest spread so every K7 state shows on the dial. */
function agentState(rand, k) {
  // The first eight agents across the business take one of each state, so the look-dev dial shows all 8.
  if (k < AGENT_STATES.length) return AGENT_STATES[(k * 3) % AGENT_STATES.length];
  const r = rand();
  if (r < 0.52) return 'idle';
  if (r < 0.7) return 'working';
  if (r < 0.78) return 'talking';
  if (r < 0.84) return 'done';
  if (r < 0.9) return 'asleep';
  if (r < 0.94) return 'needs_you';
  if (r < 0.97) return 'error';
  return 'disabled';
}

function skillState(rand) {
  const r = rand();
  if (r < 0.5) return 'idle';
  if (r < 0.66) return 'running';
  if (r < 0.86) return 'done';
  if (r < 0.92) return 'needs_you';
  return 'disabled';
}

function docState(rand, ageDays) {
  if (ageDays < 7) return rand() < 0.08 ? 'ingesting' : 'written';
  const r = rand();
  if (r < 0.02) return 'failed';
  if (r < 0.05) return 'excluded';
  return 'indexed';
}

const SOURCES = ['Uploads', 'Email', 'Calendar', 'Drive', 'CRM', 'Calls', 'Accounting', 'Helpdesk'];
const SOURCE_STATES = ['connected', 'syncing', 'synced', 'needs_reauth', 'not_configured'];

/** Documents: departments by weight, about 2% unmapped, age with a long tail, degree heavy-tailed. */
function makeDocuments(rand, n, prefix) {
  const weights = [1.3, 1.0, 0.9, 1.2, 1.4, 0.8, 0.7, 0.5];
  const total = weights.reduce((a, b) => a + b, 0);
  const docs = [];
  for (let i = 0; i < n; i++) {
    let dept = null;
    if (rand() >= 0.02) {
      let x = rand() * total;
      let k = 0;
      while (k < weights.length - 1 && x > weights[k]) {
        x -= weights[k];
        k++;
      }
      dept = k;
    }
    const u = rand();
    // A long tail: half the documents within about 40 days, some past a year.
    const ageDays = Math.round(Math.pow(u, 2.4) * 520 * 10) / 10;
    const degree = Math.max(0, Math.floor(Math.pow(1 / Math.max(0.002, rand()), 0.9)) - 1);
    const id = `doc:${prefix}-${String(i + 1).padStart(5, '0')}`;
    const state = docState(rand, ageDays);
    const doc = { id, department: dept, age_days: ageDays, degree, state };
    if (state === 'ingesting') doc.progress = Math.round(rand() * 100) / 100;
    docs.push(doc);
  }
  return docs;
}

/**
 * One business. counts: skills per department, sources, documents, workers
 * per department (the Conductor is extra).
 */
function business({ name, seed, skills, sources, documents, workers }) {
  const rand = rng(seed);
  const departments = DEPARTMENTS.map((d, position) => ({
    id: uuidOf('department', d.name),
    name: d.name,
    position,
    colour_token: d.colour,
    tagline: d.tagline,
    groups: d.groups,
  }));
  const conductor = { id: uuidOf('agent', 'Conductor'), name: 'Conductor', role: 'conductor', state: 'idle', seed: fnv1a32(uuidOf('agent', 'Conductor')) };
  const agents = [];
  let k = 0;
  departments.forEach((d, di) => {
    for (let i = 0; i < workers[di]; i++) {
      const nm = agentName(k);
      const id = uuidOf('agent', `${d.name}/${nm}`);
      const state = agentState(rand, k);
      const a = { id, name: nm, department_id: d.id, lead: i === 0, role: 'worker', state, seed: fnv1a32(id), hired_at: iso(NOW_MS - Math.floor(rand() * 240) * DAY) };
      if (state === 'working') a.progress = rand() < 0.6 ? Math.round(rand() * 100) / 100 : null;
      if (state === 'disabled') a.state_reason = rand() < 0.5 ? 'needs_setup' : 'paused';
      agents.push(a);
      k++;
    }
  });
  const skillList = [];
  departments.forEach((d, di) => {
    const names = SKILLS[d.name];
    const owners = agents.filter((a) => a.department_id === d.id);
    for (let i = 0; i < skills[di]; i++) {
      const nm = i < names.length ? names[i] : `${names[i % names.length]} ${Math.floor(i / names.length) + 1}`;
      const state = skillState(rand);
      const s = {
        id: `skill:${uuidOf('skill', `${d.name}/${nm}`)}`,
        name: nm,
        department_id: d.id,
        agent_id: owners.length ? owners[i % owners.length].id : null,
        group: d.groups[i % d.groups.length],
        state,
        runs: Math.floor(Math.pow(rand(), 1.6) * 120),
        last_run_at: iso(NOW_MS - Math.floor(rand() * 40 * 24) * 3_600_000),
      };
      if (state === 'running') s.progress = rand() < 0.5 ? Math.round(rand() * 100) / 100 : null;
      skillList.push(s);
    }
  });
  const sourceList = [];
  for (let i = 0; i < sources; i++) {
    const state = SOURCE_STATES[i % SOURCE_STATES.length];
    const s = { id: `source:${uuidOf('source', SOURCES[i])}`, name: SOURCES[i], state, count: state === 'not_configured' ? 0 : 40 + Math.floor(rand() * 2400) };
    if (state === 'syncing') s.progress = Math.round(rand() * 100) / 100;
    sourceList.push(s);
  }
  const docs = makeDocuments(rand, documents, name);
  const nodes = skillList.length + sourceList.length + docs.length;
  return {
    v: 1,
    fixture: name,
    now: NOW,
    meta: { nodes, creatures: agents.length + 1, pages_total: docs.length, docs_cap: 1000 },
    departments,
    conductor,
    agents,
    skills: skillList,
    sources: sourceList,
    documents: docs,
  };
}

/** Spread n over 8 departments with a fixed shape, summing exactly to n. */
function spread(n, shape) {
  const total = shape.reduce((a, b) => a + b, 0);
  const out = shape.map((s) => Math.floor((n * s) / total));
  let rest = n - out.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0; i = (i + 1) % out.length, rest--) out[i]++;
  return out;
}

export function instrument530() {
  const skills = [12, 10, 9, 11, 12, 8, 9, 7];
  const sources = 6;
  return business({ name: 'instrument-530', seed: 530, skills, sources, documents: 530 - sources - skills.reduce((a, b) => a + b, 0), workers: spread(59, [8, 7, 7, 8, 8, 7, 7, 7]) });
}

export function instrument1000() {
  const skills = [16, 14, 12, 15, 16, 12, 13, 10];
  const sources = 8;
  return business({ name: 'instrument-1000', seed: 1000, skills, sources, documents: 1000 - sources - skills.reduce((a, b) => a + b, 0), workers: spread(199, [1, 1, 1, 1, 1, 1, 1, 1]) });
}

export function creatures1000() {
  const b = business({ name: 'creatures-1000', seed: 4242, skills: [0, 0, 0, 0, 0, 0, 0, 0], sources: 0, documents: 0, workers: spread(999, [1, 1, 1, 1, 1, 1, 1, 1]) });
  return b;
}

export function docs8169() {
  const rand = rng(8169);
  const departments = DEPARTMENTS.map((d, position) => ({ id: uuidOf('department', d.name), name: d.name, position, colour_token: d.colour }));
  const documents = makeDocuments(rand, 8169, 'docs-8169');
  return { v: 1, fixture: 'docs-8169', now: NOW, meta: { nodes: documents.length, pages_total: documents.length, docs_cap: 1000 }, departments, documents };
}

/**
 * One ingest of 120 uploads (K6, CP-B-1): started, progress coalesced per
 * 250 ms, one knowledge.write per indexed item, finished. Times are ms from
 * the start and the absolute `at`.
 */
export function k6Ingest() {
  const rand = rng(120);
  const total = 120;
  const ingestId = uuidOf('ingest', 'uploads-2026-12-10');
  const t0 = NOW_MS - 3 * 60_000;
  const ev = [];
  const push = (ms, e) => ev.push({ type: e.type, at: iso(t0 + ms), ...e });
  push(0, { type: 'ingest.started', agent_id: null, run_id: null, ingest_id: ingestId, source: 'uploads', done: 0, total });
  let ms = 0;
  let done = 0;
  let lastProgress = -250;
  while (done < total) {
    ms += 40 + Math.floor(rand() * 90);
    done++;
    push(ms, { type: 'knowledge.write', agent_id: null, run_id: null, target: { node: `doc:uploads-${String(done).padStart(4, '0')}` }, kind: 'ingest' });
    if (ms - lastProgress >= 250 || done === total) {
      lastProgress = ms;
      push(ms, { type: 'ingest.progress', agent_id: null, run_id: null, ingest_id: ingestId, source: 'uploads', done, total });
    }
  }
  push(ms + 120, { type: 'ingest.finished', agent_id: null, run_id: null, ingest_id: ingestId, source: 'uploads', done: total, total });
  return ev;
}

/** Seven days of K6 events for Replay, in time order. */
export function k6Week() {
  const rand = rng(7);
  const b = instrument530();
  const workers = b.agents.filter((a) => a.state !== 'disabled');
  const ev = [];
  const start = NOW_MS - 7 * DAY;
  for (let day = 0; day < 7; day++) {
    const dayStart = start + day * DAY;
    // Working hours, about 90 events a day, fewer at the weekend.
    const n = day === 5 || day === 6 ? 24 : 90;
    for (let i = 0; i < n; i++) {
      const at = dayStart + (8 + rand() * 10) * 3_600_000;
      const a = workers[Math.floor(rand() * workers.length)];
      const doc = b.documents[Math.floor(rand() * b.documents.length)];
      const r = rand();
      const run = uuidOf('run', `${a.id}/${day}/${i}`);
      if (r < 0.62) ev.push({ at, type: 'knowledge.read', agent_id: a.id, run_id: run, target: { node: doc.id }, op: rand() < 0.5 ? 'search' : rand() < 0.7 ? 'read' : 'ask', count: 1 + Math.floor(rand() * 4) });
      else if (r < 0.86) ev.push({ at, type: 'knowledge.write', agent_id: a.id, run_id: run, target: { node: doc.id }, kind: 'session_commit' });
      else ev.push({ at, type: 'node.added', agent_id: null, run_id: null, node: { id: `doc:week-${day}-${i}`, kind: 'document', department: b.departments[Math.floor(rand() * 8)].id } });
    }
    // One ingest a working day.
    if (day < 5) {
      const id = uuidOf('ingest', `week-${day}`);
      const t = dayStart + 13 * 3_600_000;
      const total = 10 + Math.floor(rand() * 40);
      ev.push({ at: t, type: 'ingest.started', agent_id: null, run_id: null, ingest_id: id, source: SOURCES[day % SOURCES.length].toLowerCase(), done: 0, total });
      ev.push({ at: t + 30_000, type: 'ingest.progress', agent_id: null, run_id: null, ingest_id: id, source: SOURCES[day % SOURCES.length].toLowerCase(), done: Math.floor(total / 2), total });
      ev.push({ at: t + 60_000, type: 'ingest.finished', agent_id: null, run_id: null, ingest_id: id, source: SOURCES[day % SOURCES.length].toLowerCase(), done: total, total });
    }
  }
  ev.sort((x, y) => x.at - y.at || (x.type < y.type ? -1 : 1));
  return ev.map((e) => ({ ...e, at: iso(Math.round(e.at)) }));
}

const json = (o) => `${JSON.stringify(o, null, 1)}\n`;
const ndjson = (xs) => xs.map((x) => JSON.stringify(x)).join('\n') + '\n';

/** Every fixture file's name and contents. */
export function allFixtures() {
  return {
    'instrument-530.json': json(instrument530()),
    'instrument-1000.json': json(instrument1000()),
    'creatures-1000.json': json(creatures1000()),
    'docs-8169.json': JSON.stringify(docs8169()) + '\n',
    'k6-ingest.ndjson': ndjson(k6Ingest()),
    'k6-week.ndjson': ndjson(k6Week()),
  };
}

export function writeFixtures(outDir) {
  const files = allFixtures();
  for (const [name, body] of Object.entries(files)) writeFileSync(resolve(outDir, name), body);
  return Object.keys(files);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const out = resolve(process.argv[2] ?? new URL('.', import.meta.url).pathname);
  for (const f of writeFixtures(out)) console.log(`wrote ${f}`);
}
