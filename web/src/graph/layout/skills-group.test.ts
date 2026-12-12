import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GraphPayload } from '../types';
import { AGENT_SEATS, domainTabs, leavesOf, skillsHierarchy } from './skills-group';
import { skillsColumns } from './skills-columns';
import { skillsRadial } from './skills-radial';

const fixture = (n: number): GraphPayload => JSON.parse(readFileSync(join(__dirname, `../../../tests/fixtures/skills/skills-tree-${n}.json`), 'utf8')).payload;

/** A skill linked by agents in two departments (and twice in one). */
function twoDepts(): GraphPayload {
  const node = (id: string, kind: string, label: string, data: Record<string, unknown>) => ({ id, kind, label, status: kind === 'skill' ? 'live' : 'idle', data }) as GraphPayload['nodes'][number];
  const skill = (slug: string, sector: string, extra: Record<string, unknown> = {}) =>
    node(`skill:${slug}@${sector}`, 'skill', slug, { slug, name: slug, domain: 'Content', group_name: 'Scripts', group: 'Content/Scripts', sector, depth: 0, builds_on: [], ...extra });
  return {
    nodes: [
      node('core', 'core', 'Skills', {}),
      node('department:d1', 'department', 'Content', { department_id: 'd1', sector: 'd1', position: 0 }),
      node('department:d2', 'department', 'Revenue', { department_id: 'd2', sector: 'd2', position: 1 }),
      node('agent:a1', 'agent', 'Quill', { agent_id: 'a1', sector: 'd1' }),
      node('agent:a2', 'agent', 'Scout', { agent_id: 'a2', sector: 'd1' }),
      node('agent:a3', 'agent', 'Ledger', { agent_id: 'a3', sector: 'd2' }),
      skill('write-hook', 'd1'),
      skill('write-hook', 'd2'),
      skill('plan-reel', 'd1'),
    ],
    edges: [
      { source: 'agent:a1', target: 'skill:write-hook@d1', kind: 'uses_skill' },
      { source: 'agent:a2', target: 'skill:write-hook@d1', kind: 'uses_skill' },
      { source: 'agent:a2', target: 'skill:plan-reel@d1', kind: 'uses_skill' },
      { source: 'agent:a3', target: 'skill:write-hook@d2', kind: 'uses_skill' },
    ],
    meta: {} as GraphPayload['meta'],
  };
}

describe('skills-group (W07-03)', () => {
  it('department mode: a skill linked in two departments appears once in each; the core caption counts links', () => {
    const h = skillsHierarchy(twoDepts(), 'department');
    expect(h.seats.map((s) => s.name)).toEqual(['Content', 'Revenue']);
    const content = leavesOf({ ...h, seats: [h.seats[0]] }).map((l) => l.slug);
    // Linked by two agents in Content, it is still one leaf there.
    expect(content.filter((s) => s === 'write-hook')).toHaveLength(1);
    expect(leavesOf({ ...h, seats: [h.seats[1]] }).map((l) => l.slug)).toEqual(['write-hook']);
    expect(h.leaves).toBe(3);
    expect(h.skills).toBe(2);
    expect(h.caption).toBe('3 links · 2 departments');
    // Groups are the department's agents.
    expect(h.seats[0].groups.map((g) => g.name).sort()).toEqual(['Scout']);
  });

  it('agent mode: the 16 agents with the most skills get seats, the rest share "Other agents"', () => {
    const p = fixture(400);
    const h = skillsHierarchy(p, 'agent');
    const agentSeats = h.seats.filter((s) => s.kind === 'agent');
    expect(agentSeats).toHaveLength(AGENT_SEATS);
    const other = h.seats.find((s) => s.kind === 'other');
    expect(other?.name).toBe('Other agents');
    // Seats go by skill count, so no agent outside the 16 has more skills than the 16th.
    const counts = new Map<string, number>();
    for (const e of p.edges) if (e.kind === 'uses_skill') counts.set(e.source, (counts.get(e.source) ?? 0) + 1);
    const seatedMin = Math.min(...agentSeats.map((s) => s.count));
    const seatedRefs = new Set(agentSeats.map((s) => `agent:${s.ref}`));
    for (const [a] of counts) if (!seatedRefs.has(a)) expect(counts.get(a)! <= seatedMin + 0).toBe(true);
    // Groups are domains.
    const domains = new Set(p.nodes.filter((n) => n.kind === 'skill').map((n) => String(n.data.domain)));
    for (const s of h.seats) for (const g of s.groups) expect(domains.has(g.name)).toBe(true);
  });

  it('both layouts take every grouping', () => {
    const p = fixture(200);
    for (const by of ['domain', 'department', 'agent'] as const) {
      const h = skillsHierarchy(p, by);
      const G = h.seats.reduce((t, s) => t + s.groups.length, 0);
      for (const l of [skillsRadial(h, { w: 1144, h: 540 }), skillsColumns(h, { w: 1144, h: 540 })]) {
        expect(l.nodes.length).toBe(1 + h.seats.length + G + h.leaves);
        expect(new Set(l.nodes.map((n) => n.id)).size).toBe(l.nodes.length);
      }
    }
  });

  it('domain tabs: alphabetical, General last', () => {
    expect(domainTabs(fixture(79)).map((t) => `${t.name} ${t.count}`)).toEqual([
      'Client work 7',
      'Content 26',
      'Design 4',
      'Engineering 11',
      'Finance 5',
      'Operating system 10',
      'Revenue 7',
      'Voice 3',
      'General 6',
    ]);
  });
});
