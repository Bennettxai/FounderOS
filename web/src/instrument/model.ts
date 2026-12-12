/**
 * The Instrument's model: the departments, agents, skills, sources and
 * documents the scenes read. Two sources feed it: the real graph
 * (modelFromGraph, M07's view=brain and view=brain_core) and the B-03
 * fixtures (buildModel, served beside test builds, never bundled). Creature colours come from the department tokens
 * through creatures/palette.ts.
 */
import { conductorColours, fnv1a32, workerColours, type CreatureColours, type Rgb } from '../creatures/palette';
import type { GraphNode, GraphPayload } from '../graph/types';
import type { AgentState } from '../creatures/rig';
import type { InstrumentColours } from './tokens';

export type FxDepartment = {
  id: string;
  name: string;
  position: number;
  colour_token: string | null;
  tagline?: string;
  groups?: string[];
  /** The true page count from brain meta (never the drawn count). */ files_total?: number | null;
};
export type FxAgent = { id: string; name: string; department_id: string; lead: boolean; state: AgentState; state_reason?: string; progress?: number | null; seed: number; hired_at: string };
export type FxSkill = {
  id: string;
  name: string;
  department_id: string;
  agent_id: string | null;
  group: string;
  state: 'idle' | 'running' | 'done' | 'needs_you' | 'disabled';
  progress?: number | null;
  runs: number;
  last_run_at: string;
};
export type FxSource = { id: string; name: string; state: 'connected' | 'syncing' | 'synced' | 'needs_reauth' | 'not_configured'; count: number; progress?: number };
export type FxDocument = {
  id: string;
  department: number | null;
  age_days: number;
  degree: number;
  state: 'indexed' | 'ingesting' | 'written' | 'failed' | 'excluded';
  progress?: number;
  uri?: string;
  title?: string;
};
export type Fixture = {
  fixture: string;
  now: string;
  meta: { nodes: number; creatures?: number; pages_total: number; docs_cap: number };
  departments: FxDepartment[];
  conductor?: { id: string; name: string; state: AgentState; seed: number };
  agents?: FxAgent[];
  skills?: FxSkill[];
  sources?: FxSource[];
  documents: FxDocument[];
};
export type K6Event = { type: string; at: string; agent_id?: string | null; ingest_id?: string; source?: string; done?: number; total?: number; target?: { node?: string } };

export type Agent = FxAgent & { colours: CreatureColours; slot: number };
export type Department = FxDepartment & { slot: number; agents: Agent[]; skills: FxSkill[]; docs: FxDocument[]; anchor: Rgb };
export type Model = {
  fx: Fixture;
  depts: Department[];
  conductor: { id: string; name: string; state: AgentState; seed: number; colours: CreatureColours };
  sources: FxSource[];
  documents: FxDocument[];
  unmapped: FxDocument[];
  pagesTotal: number;
};

const FX = '/__kg-fixtures';
export async function loadJson<T>(name: string): Promise<T> {
  const res = await fetch(`${FX}/${name}`);
  if (!res.ok) throw new Error(`fixture ${name}: ${res.status}`);
  return (await res.json()) as T;
}
export async function loadNdjson(name: string): Promise<K6Event[]> {
  const res = await fetch(`${FX}/${name}`);
  if (!res.ok) throw new Error(`fixture ${name}: ${res.status}`);
  return (await res.text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as K6Event);
}

const toRgb = (c: readonly number[]): Rgb => [c[0], c[1], c[2]];

/** Build the model; `docs` overrides the documents (the L3 cap frame draws docs-8169 under the 530 business). */
export function buildModel(fx: Fixture, colours: InstrumentColours, docs?: Fixture, hueShift = 0): Model {
  const documents = docs?.documents ?? fx.documents;
  const depts: Department[] = [...fx.departments]
    .sort((a, b) => a.position - b.position)
    .map((d, slot) => ({
      ...d,
      slot,
      anchor: toRgb(colours.dept[slot % 8]), // more than 8 departments reuse the 8 families (L-B-5)
      agents: [],
      skills: [],
      docs: [],
    }));
  const byId = new Map(depts.map((d) => [d.id, d]));
  for (const a of fx.agents ?? []) {
    const d = byId.get(a.department_id);
    if (!d) continue;
    d.agents.push({ ...a, slot: d.slot, colours: workerColours(d.anchor, a.seed, hueShift) });
  }
  for (const s of fx.skills ?? []) byId.get(s.department_id)?.skills.push(s);
  const unmapped: FxDocument[] = [];
  for (const doc of documents) {
    if (doc.department === null || !depts[doc.department]) unmapped.push(doc);
    else depts[doc.department].docs.push(doc);
  }
  const c = fx.conductor ?? { id: 'conductor', name: 'Conductor', state: 'idle' as AgentState, seed: 1 };
  return {
    fx,
    depts,
    conductor: { ...c, colours: conductorColours(toRgb(colours.ink100)) },
    sources: fx.sources ?? [],
    documents,
    unmapped,
    pagesTotal: docs?.meta.pages_total ?? fx.meta.pages_total,
  };
}

/** Document radius as a fraction of R by age (§5.3): today at 0.92R, a year or more at 0.20R. */
export function ageRadius(ageDays: number): number {
  const k = Math.min(1, Math.max(0, Math.log(1 + Math.max(0, ageDays)) / Math.log(366)));
  return 0.2 + 0.72 * (1 - k);
}

/** A seeded spread in [0, 1) from an id (FNV-1a), for bearings within a sector. */
export function idSpread(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Thousands with a comma ("8,169"), never rounded. */
export const fmt = (n: number) => n.toLocaleString('en-US');
/** A three-digit mono count ("042"); four digits and up keep the comma. */
export const pad3 = (n: number) => (n < 1000 ? String(n).padStart(3, '0') : fmt(n));
/** A bearing numeral ("045"). */
export const bearingLabel = (b: number) => String(Math.round(((b % 360) + 360) % 360)).padStart(3, '0');

// ---------------------------------------------------------------- the live model (P3)

const DAY = 86_400_000;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const numOr = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const uuidOf = (id: string) => id.replace(/^[a-z_]+:/, '');

/** A 2.1 agent status to its K7 state (CR55: needs_setup and paused are `disabled` with a reason). */
export function agentStateOf(status: string): { state: AgentState; reason?: string } {
  switch (status) {
    case 'working':
    case 'running':
      return { state: 'working' };
    case 'talking':
      return { state: 'talking' };
    case 'needs_you':
    case 'waiting_approval':
    case 'awaiting_approval':
      return { state: 'needs_you' };
    case 'error':
    case 'failed':
      return { state: 'error' };
    case 'done':
      return { state: 'done' };
    case 'asleep':
      return { state: 'asleep' };
    case 'needs_setup':
    case 'paused':
    case 'archived':
      return { state: 'disabled', reason: status };
    case 'disabled':
      return { state: 'disabled' };
    default:
      return { state: 'idle' };
  }
}

/** A skill's fill from real data (§4.3): running, done within 24 h, needs you, draft or disabled, else idle. */
export function skillStateOf(n: Pick<GraphNode, 'status' | 'data'>, now: number): FxSkill['state'] {
  const d = n.data ?? {};
  if (d.draft === true || n.status === 'disabled' || n.status === 'draft') return 'disabled';
  if (n.status === 'running' || n.status === 'working') return 'running';
  if (n.status === 'needs_you' || n.status === 'waiting_approval') return 'needs_you';
  const last = str(d.last_run_at);
  const ok = d.last_run_ok !== false && n.status !== 'error';
  if (last && ok && now - Date.parse(last) <= DAY) return 'done';
  return 'idle';
}

/** A document's fill from real data (§4.3): being ingested, written in 7 days, failed, excluded, else indexed. */
export function docStateOf(n: Pick<GraphNode, 'status' | 'data'>, ageDays: number): FxDocument['state'] {
  const s = str(n.data?.state) ?? n.status;
  if (s === 'ingesting') return 'ingesting';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'excluded') return 'excluded';
  if (ageDays < 7) return 'written';
  return 'indexed';
}

/** A source's fill (§4.3): syncing, synced within 24 h, needs reauth, not configured, else connected. */
export function sourceStateOf(n: Pick<GraphNode, 'status' | 'data'>, now: number): FxSource['state'] {
  if (n.status === 'syncing') return 'syncing';
  if (n.status === 'needs_reauth' || n.status === 'reauth') return 'needs_reauth';
  if (n.status === 'not_configured' || n.status === 'needs_setup') return 'not_configured';
  const last = str(n.data?.synced_at);
  if (last && now - Date.parse(last) <= DAY) return 'synced';
  return 'connected';
}

export type LiveInputs = {
  /** view=brain: departments, agents, skills and the rest set of pages. */
  brain: GraphPayload;
  /** view=brain_core: at most 1,000 pages behind the core (the honest cap), when loaded. */
  core?: GraphPayload | null;
  /** Live K7 states by agent id, from A's stream when it lands (overrides the payload's status). */
  states?: ReadonlyMap<string, { state: AgentState; state_reason?: string; progress?: number | null }>;
  /** Creature seeds by agent id (B-52's table, through B-creatures' API, when it lands). */
  seeds?: ReadonlyMap<string, number>;
};

/**
 * The Instrument model from the real graph (M07's view=brain and view=brain_core).
 * Nothing is invented: a department with no pages has no band, a skill with no
 * runs says so, and the core shows `pages_total`, never a count of what is drawn.
 */
export function modelFromGraph(inp: LiveInputs, colours: InstrumentColours): Model {
  const { brain } = inp;
  const now = Date.parse(brain.meta.built_at) || Date.now();
  const nodes = brain.nodes;
  const deptNodes = nodes.filter((n) => n.kind === 'department').sort((a, b) => numOr(a.data.position, 0) - numOr(b.data.position, 0));
  const deptIdOf = (n: GraphNode): string | null => str(n.data?.department_id) ?? (n.parent_id?.startsWith('department:') ? uuidOf(n.parent_id) : null);
  const roleOf = new Map(nodes.filter((n) => n.kind === 'agent').map((n) => [n.id, str(n.data.role) ?? n.label]));
  const skills: FxSkill[] = nodes
    .filter((n) => n.kind === 'skill')
    .map((n) => {
      const used = Array.isArray(n.data.used_by) ? (n.data.used_by as unknown[]).map(String) : [];
      return {
        id: n.id,
        name: n.label,
        department_id: deptIdOf(n) ?? '',
        agent_id: used[0] ?? null,
        // 2.1 W07's group when the payload has one; else the skill's agent's role, so depth 2 is the agent's own set.
        group: str(n.data.group) ?? roleOf.get(used[0] ?? '') ?? 'Unassigned',
        state: skillStateOf(n, now),
        progress: typeof n.data.progress === 'number' ? (n.data.progress as number) : null,
        runs: numOr(n.data.runs, 0),
        last_run_at: str(n.data.last_run_at) ?? '',
      };
    });
  const agents: FxAgent[] = nodes
    .filter((n) => n.kind === 'agent')
    .map((n) => {
      const live = inp.states?.get(n.id);
      const st = live ? { state: live.state, reason: live.state_reason } : agentStateOf(n.status);
      return {
        id: n.id,
        name: n.label,
        department_id: deptIdOf(n) ?? '',
        lead: n.data.lead === true,
        state: st.state,
        state_reason: st.reason,
        progress: live?.progress ?? null,
        seed: inp.seeds?.get(n.id) ?? fnv1a32(uuidOf(n.id)),
        hired_at: str(n.data.created_at) ?? '',
      };
    });
  const slotOfDept = new Map(deptNodes.map((d, i) => [str(d.data.department_id) ?? uuidOf(d.id), i]));
  const pages = new Map<string, GraphNode>();
  for (const n of [...nodes, ...(inp.core?.nodes ?? [])]) if (n.kind === 'knowledge_page') pages.set(n.id, n);
  const documents: FxDocument[] = [...pages.values()].map((n) => {
    const mod = str(n.data.modified_at);
    const age = mod ? Math.max(0, (now - Date.parse(mod)) / DAY) : 365;
    const dep = str(n.data.department_id);
    const slot = dep != null ? slotOfDept.get(dep) : undefined;
    return { id: n.id, department: slot ?? null, age_days: age, degree: numOr(n.data.degree, 0), state: docStateOf(n, age), uri: str(n.data.uri) ?? undefined, title: str(n.data.title) ?? n.label };
  });
  const sources: FxSource[] = nodes
    .filter((n) => n.kind === 'connector')
    .map((n) => ({ id: n.id, name: n.label, state: sourceStateOf(n, now), count: numOr(n.data.count, 0), progress: typeof n.data.progress === 'number' ? (n.data.progress as number) : undefined }));
  const coreMeta = (brain.meta as { core?: { pages_total?: number | null } }).core;
  const pagesTotal = coreMeta?.pages_total ?? documents.length;
  const fx: Fixture = {
    fixture: brain.meta.content_key,
    now: new Date(now).toISOString(),
    meta: { nodes: nodes.length, creatures: agents.length, pages_total: pagesTotal, docs_cap: 1000 },
    departments: deptNodes.map((d, i) => ({
      id: str(d.data.department_id) ?? uuidOf(d.id),
      name: d.label,
      position: i,
      colour_token: str(d.data.colour_token),
      tagline: str(d.data.tagline) ?? undefined,
      files_total: (brain.meta as { departments?: { id: string; files_total?: number | null }[] }).departments?.find((m) => m.id === (str(d.data.department_id) ?? uuidOf(d.id)))?.files_total ?? null,
      groups: [...new Set(skills.filter((s) => s.department_id === (str(d.data.department_id) ?? uuidOf(d.id))).map((s) => s.group))],
    })),
    conductor: { id: 'conductor', name: 'Conductor', state: 'idle', seed: 1 },
    agents,
    skills,
    sources,
    documents,
  };
  return buildModel(fx, colours);
}
