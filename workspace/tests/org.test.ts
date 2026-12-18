import { describe, expect, test } from 'vitest';
import {
  AgentsResponseSchema,
  DepartmentsResponseSchema,
  buildOrg,
  flattenNodes,
  type Agent,
  type Department,
} from '../src/shared/org';

const dept = (id: string, name: string, order: number): Department => ({
  id,
  name,
  slug: id,
  tagline: `${name} tagline`,
  color: '#f2f2f2',
  order,
});

const agent = (id: string, departmentId: string, over: Partial<Agent> = {}): Agent => ({
  id,
  departmentId,
  name: id.replace(/-/g, ' '),
  role: 'role',
  status: 'active',
  tier: 'worker',
  description: '',
  model: 'm',
  tools: [],
  parentId: null,
  instance: 'builtin',
  ...over,
});

const DEPTS = [dept('dept-tech', 'TECH', 3), dept('dept-sales', 'Sales', 1), dept('dept-finance', 'Finances', 4)];
const AGENTS: Agent[] = [
  agent('conductor', 'dept-tech', { tier: 'lead', name: 'Conductor' }),
  agent('sales-agent', 'dept-sales', { tier: 'lead', name: 'Sales Agent' }),
  agent('lead-pulse', 'dept-sales', { parentId: 'sales-agent', name: 'Lead Pulse' }),
  agent('brand-deals', 'dept-sales', { parentId: 'sales-agent', name: 'Brand Deals', status: 'planned' }),
  agent('legacy', 'dept-sales', { parentId: 'sales-agent', name: 'Legacy' }),
  agent('legacy-fan', 'dept-sales', { parentId: 'legacy', name: 'Legacy Fan', status: 'idle' }),
  agent('data-agent', 'dept-tech', { tier: 'lead', name: 'Data Agent' }),
  agent('vector-auditor', 'dept-tech', { parentId: 'data-agent', name: 'Vector Auditor' }),
  agent('payments', 'dept-finance', { tier: 'lead', name: 'Payments', status: 'planned' }),
];

describe('API response schemas', () => {
  test('parse the shape /api/agents and /api/departments return', () => {
    const a = AgentsResponseSchema.parse({
      agents: [
        {
          id: 'x',
          departmentId: 'dept-tech',
          name: 'X',
          role: 'r',
          status: 'active',
          tier: 'lead',
          description: 'd',
          model: 'm',
          tools: ['t'],
          parentId: null,
          instance: 'builtin',
          extra: 'ignored',
        },
      ],
    });
    expect(a.agents[0]).not.toHaveProperty('extra');
    const d = DepartmentsResponseSchema.parse({ departments: [DEPTS[0]] });
    expect(d.departments[0]?.name).toBe('TECH');
  });

  test('keep an unknown status as reported instead of failing the whole roster', () => {
    const a = AgentsResponseSchema.parse({ agents: [{ ...AGENTS[1], status: 'rebooting' }] });
    expect(a.agents[0]?.status).toBe('rebooting');
  });

  test('reject a response without the agents list', () => {
    expect(AgentsResponseSchema.safeParse({ items: [] }).success).toBe(false);
    expect(AgentsResponseSchema.safeParse({ agents: [{ id: 'no-name' }] }).success).toBe(false);
  });
});

describe('buildOrg: operator -> Conductor -> pillars -> workers', () => {
  const org = buildOrg(DEPTS, AGENTS);

  test('pulls the Conductor out of its department into the super-agent slot', () => {
    expect(org.conductor?.id).toBe('conductor');
    const tech = org.pillars.find((p) => p.department.id === 'dept-tech')!;
    expect(flattenNodes(tech.roots).map((n) => n.agent.id)).not.toContain('conductor');
  });

  test('orders pillars by department order', () => {
    expect(org.pillars.map((p) => p.department.name)).toEqual(['Sales', 'TECH', 'Finances']);
  });

  test('nests workers under the agent that delegates to them, leads first then by name', () => {
    const sales = org.pillars[0]!;
    expect(sales.roots.map((n) => n.agent.id)).toEqual(['sales-agent']);
    expect(sales.roots[0]!.children.map((n) => n.agent.id)).toEqual(['brand-deals', 'lead-pulse', 'legacy']);
    expect(sales.roots[0]!.children[2]!.children.map((n) => n.agent.id)).toEqual(['legacy-fan']);
  });

  test('counts every agent, the Conductor included', () => {
    expect(org.totalAgents).toBe(AGENTS.length);
    expect(org.activeAgents).toBe(AGENTS.filter((a) => a.status === 'active').length);
  });

  test('places every agent exactly once', () => {
    const placed = [
      ...(org.conductor ? [org.conductor.id] : []),
      ...org.pillars.flatMap((p) => flattenNodes(p.roots).map((n) => n.agent.id)),
      ...flattenNodes(org.unassigned).map((n) => n.agent.id),
    ];
    expect(placed.sort()).toEqual(AGENTS.map((a) => a.id).sort());
  });

  test('an agent whose parent left the roster surfaces at its pillar root', () => {
    const o = buildOrg(DEPTS, [...AGENTS, agent('orphan', 'dept-sales', { parentId: 'gone' })]);
    expect(o.pillars[0]!.roots.map((n) => n.agent.id)).toContain('orphan');
  });

  test('an agent whose department is missing is shown as unassigned, not dropped', () => {
    const o = buildOrg(DEPTS, [...AGENTS, agent('stray', 'dept-nowhere')]);
    expect(o.unassigned.map((n) => n.agent.id)).toEqual(['stray']);
  });

  test('a parent cycle cannot hide agents', () => {
    const o = buildOrg(DEPTS, [
      agent('a', 'dept-sales', { parentId: 'b' }),
      agent('b', 'dept-sales', { parentId: 'a' }),
    ]);
    const ids = flattenNodes(o.pillars[0]!.roots).map((n) => n.agent.id);
    expect(ids.sort()).toEqual(['a', 'b']);
  });

  test('works with no Conductor at all', () => {
    const o = buildOrg(DEPTS, AGENTS.filter((a) => a.id !== 'conductor'));
    expect(o.conductor).toBeNull();
  });
});
