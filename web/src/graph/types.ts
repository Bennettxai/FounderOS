/**
 * The shared graph engine's data model (SPEC §7.4). `GET /api/v1/fos/graph?view=`
 * returns a GraphPayload; every view (knowledge, skills, team, blueprint) uses
 * these kinds, and each view has its own pure layout module under ./layout.
 */
export const NODE_KINDS = [
  'core',
  'department',
  'agent',
  'person',
  'task',
  'skill',
  'tool',
  'knowledge_folder',
  'knowledge_page',
  'computer',
  'connector',
  'model',
  'store',
  'daemon',
] as const;
export type GraphNodeKind = (typeof NODE_KINDS)[number];

export const EDGE_KINDS = [
  'pillar',
  'member_of',
  'reports_to',
  'does',
  'uses_skill',
  'uses_tool',
  'reads',
  'cites',
  'runs_on',
  'uses',
  'delivers_to',
  'writes',
  'depends_on',
  'related',
] as const;
export type GraphEdgeKind = (typeof EDGE_KINDS)[number];

export type GraphNode = {
  id: string;
  kind: GraphNodeKind;
  label: string;
  parent_id?: string | null;
  /** Knowledge view: 0 core and support agents, 1 departments, 2 workers, 3 skills, 4 tools; null inside the core. */
  ring?: number | null;
  status: string;
  data: Record<string, unknown>;
};

export type GraphEdge = { source: string; target: string; kind: GraphEdgeKind };

/** The OE state model (M07 §3.5). */
export type OEState = 'live' | 'snapshot' | 'down' | 'none';

export type GraphOEMeta = {
  state: OEState;
  /** Seconds since the read the payload uses; null when there is none. */
  age_s: number | null;
  captured_at: string | null;
  keyword_only: boolean;
  degraded: string[];
  warnings: string[];
  /** The real error when state is down. */
  error?: string | null;
};

export type GraphMeta = {
  view: string;
  built_at: string;
  content_key: string;
  oe: GraphOEMeta;
  counts: Record<string, number>;
  caps_hit: { contexts: boolean; edges: boolean; entities: boolean };
  /** Each nullable: a failed read stays null, never 0. */
  stats: Record<string, number | null>;
  /** Grouping containers (machine, cloud, group), not node kinds. */
  containers?: { id: string; kind: string; label: string; members: string[] }[];
  /** Knowledge view: departments with no workers, listed in the directory as "No agents yet". */
  empty_departments?: { id: string; label: string }[];
};

export type GraphPayload = { nodes: GraphNode[]; edges: GraphEdge[]; meta: GraphMeta };

/** Rings of the knowledge view (M07 §3.2.2). */
export const RING = { core: 0, department: 1, worker: 2, skill: 3, tool: 4 } as const;

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };
