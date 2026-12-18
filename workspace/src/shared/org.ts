/**
 * The agent org for the BUILD canvas: operator -> Conductor (super agent) ->
 * pillars (departments) -> workers.
 *
 * Ported from the root app (desktop/ cannot import it): buildNodes and
 * flattenNodes from lib/hierarchy.ts, and the Conductor split from
 * app/org/page.tsx. Two honest additions: agents whose department is missing
 * land in `unassigned` instead of vanishing, and a parent cycle cannot hide
 * agents.
 */
import { z } from 'zod';

export const DepartmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  slug: z.string().default(''),
  tagline: z.string().default(''),
  color: z.string().default(''),
  order: z.number().default(0),
});

// Lenient on the enums (status, tier) so one new value on the mini cannot
// blank the whole canvas; the card shows whatever was reported.
export const AgentSchema = z.object({
  id: z.string().min(1),
  departmentId: z.string().nullable().default(null),
  name: z.string().min(1),
  role: z.string().default(''),
  status: z.string().default('unknown'),
  tier: z.string().default('worker'),
  description: z.string().default(''),
  model: z.string().default(''),
  tools: z.array(z.string()).default([]),
  parentId: z.string().nullable().default(null),
  instance: z.string().default('builtin'),
});

export const DepartmentsResponseSchema = z.object({ departments: z.array(DepartmentSchema) });
export const AgentsResponseSchema = z.object({ agents: z.array(AgentSchema) });

export type Department = z.infer<typeof DepartmentSchema>;
export type Agent = z.infer<typeof AgentSchema>;

export type AgentNode = { agent: Agent; children: AgentNode[] };
export type Pillar = { department: Department; roots: AgentNode[] };

export type OrgModel = {
  conductor: Agent | null;
  pillars: Pillar[];
  unassigned: AgentNode[];
  totalAgents: number;
  activeAgents: number;
};

export const CONDUCTOR_ID = 'conductor';

const TIER_ORDER: Record<string, number> = { lead: 0, specialist: 1, worker: 2 };
const tierRank = (tier: string) => TIER_ORDER[tier] ?? 3;

function byTierThenName(a: Agent, b: Agent): number {
  return tierRank(a.tier) - tierRank(b.tier) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function buildNodes(agents: Agent[]): AgentNode[] {
  const ids = new Set(agents.map((a) => a.id));
  const sorted = [...agents].sort(byTierThenName);
  // An agent whose parent left the roster surfaces at the root rather than vanishing.
  const parentOf = (a: Agent) => (a.parentId !== null && a.parentId !== a.id && ids.has(a.parentId) ? a.parentId : null);
  const placed = new Set<string>();
  const childrenOf = (parentId: string | null): AgentNode[] =>
    sorted
      .filter((a) => parentOf(a) === parentId && !placed.has(a.id))
      .map((agent) => {
        placed.add(agent.id);
        return { agent, children: childrenOf(agent.id) };
      });
  const roots = childrenOf(null);
  // Anything still unplaced sits on a parent cycle; break it at the first agent.
  for (const agent of sorted) {
    if (placed.has(agent.id)) continue;
    placed.add(agent.id);
    roots.push({ agent, children: childrenOf(agent.id) });
  }
  return roots;
}

export function flattenNodes(nodes: AgentNode[]): AgentNode[] {
  return nodes.flatMap((n) => [n, ...flattenNodes(n.children)]);
}

export function buildOrg(departments: Department[], agents: Agent[]): OrgModel {
  const conductor = agents.find((a) => a.id === CONDUCTOR_ID) ?? null;
  const rest = agents.filter((a) => a.id !== CONDUCTOR_ID);
  const deptIds = new Set(departments.map((d) => d.id));
  const pillars = [...departments]
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .map((department) => ({
      department,
      roots: buildNodes(rest.filter((a) => a.departmentId === department.id)),
    }));
  const unassigned = buildNodes(rest.filter((a) => a.departmentId === null || !deptIds.has(a.departmentId)));
  return {
    conductor,
    pillars,
    unassigned,
    totalAgents: agents.length,
    activeAgents: agents.filter((a) => a.status === 'active').length,
  };
}
