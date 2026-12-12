/**
 * Blueprint fixtures (M09): payloads shaped like the Go compile of
 * GET /graph?view=blueprint (containers, groups, sources and problems in
 * meta), for the e2e mock, the layout test and the 300-node perf trace.
 */
type Node = { id: string; kind: string; label: string; status: string; data: Record<string, unknown> };
type Edge = { source: string; target: string; kind: string };
type Group = {
  id: string;
  label: string;
  container_id: string;
  parent_id: string | null;
  level: number;
  kind_filter: string[];
  node_id: string | null;
  members: string[];
  unavailable: string | null;
};
type Container = { id: string; kind: string; label: string; members: string[]; node_id?: string; order?: number };
export type BlueprintFixture = {
  nodes: Node[];
  edges: Edge[];
  meta: {
    view: string;
    built_at: string;
    compiled_at: string;
    content_key: string;
    counts: Record<string, number>;
    caps_hit: { contexts: boolean; edges: boolean; entities: boolean };
    stats: Record<string, number | null>;
    containers: Container[];
    groups: Group[];
    problems?: { code: string; message: string; node_id?: string; edge?: Edge }[];
    sources: { registry: string; state: string; rows: number; error?: string; groups: string[] }[];
    /** W08-07: the owner's person node, and the chain "Trace the chain" walks. */
    operator_id: string | null;
    spine: { from: string; to: string[] }[];
  };
};

export type FixtureOptions = {
  departments?: number;
  agentsPerDept?: number;
  /** Agents per department, in order (overrides agentsPerDept). */
  agentsByDept?: number[];
  skills?: number;
  skillGroups?: number;
  people?: number;
  connectors?: { slug: string; name: string; state: 'live' | 'key_saved' | 'error' | 'not_set_up' }[];
  computers?: number;
  daemons?: number;
  /** Registries that failed (their groups show Source unavailable). */
  failing?: { registry: string; error: string }[];
  /** Add one dangling edge (a problem). */
  problem?: boolean;
  /** Only the workspace, this install and its database. */
  fresh?: boolean;
};

export const WS = '00000000-0000-4000-8000-0000000000aa';
export const NOW = '2026-11-23T09:00:00Z';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const HREF: Record<string, (rid: string) => string | null> = {
  agent: (r) => `/agents?agent=${r}`,
  department: (r) => `/agents?dept=${r}`,
  person: () => '/settings#members',
  skill: (r) => `/skills/${r}`,
  connector: (r) => `/connections#${r}`,
  model: () => '/settings#models',
  computer: (r) => (r === 'install' ? null : `/compute/${r}`),
  core: () => '/settings#workspace',
  store: () => null,
  daemon: () => null,
};

const REASON: Record<string, string> = {
  live: 'Verified working.',
  configured: 'Present; not verified yet.',
  error: 'Its check failed.',
  not_set_up: 'Not set up.',
  off: 'Paused.',
};

export function buildBlueprint(o: FixtureOptions = {}): BlueprintFixture {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const groups: Group[] = [];
  const add = (kind: string, rid: string, label: string, status: string, group: string, sub: string, facts: Record<string, string> = {}, extra: Record<string, unknown> = {}) => {
    const n: Node = {
      id: `${kind}:${rid}`,
      kind,
      label,
      status,
      data: { group_id: group, sub, facts, source: kind, href: HREF[kind]?.(rid) ?? null, status_reason: REASON[status] ?? '', ...extra },
    };
    nodes.push(n);
    return n.id;
  };
  const link = (s: string, t: string, k: string) => edges.push({ source: s, target: t, kind: k });
  const g = (gid: string, label: string, container: string, parent: string | null, level: number, kinds: string[], node: string | null = null) =>
    groups.push({ id: gid, label, container_id: container, parent_id: parent, level, kind_filter: kinds, node_id: node, members: [], unavailable: null });

  const core = add('core', WS, 'Acme', 'live', '', 'Workspace', {}, { container_id: 'container:workspace' });
  const install = add('computer', 'install', 'studio-mac.local', 'live', '', 'This install', { hostname: 'studio-mac.local' }, { container_id: 'container:install', install: true });
  g('group:departments', 'Departments', 'container:workspace', null, 1, ['department', 'agent']);
  g('group:unassigned', 'Unassigned agents', 'container:workspace', 'group:departments', 2, ['agent']);
  g('group:skills', 'Skills', 'container:workspace', null, 1, ['skill']);
  g('group:people', 'People', 'container:workspace', null, 3, ['person']);
  g('group:install:stores', 'Stores', 'container:install', null, 1, ['store']);
  g('group:install:daemons', 'Daemons', 'container:install', null, 1, ['daemon']);
  g('group:cloud:connectors', 'Connectors', 'container:cloud', null, 1, ['connector']);
  g('group:cloud:models', 'Models', 'container:cloud', null, 1, ['model']);
  g('group:cloud:stores', 'Cloud stores', 'container:cloud', null, 1, ['store']);

  const pg = add('store', 'postgres', 'BusinessOS database', 'live', 'group:install:stores', 'Store', { where: 'This install' });
  link(pg, install, 'runs_on');
  const containers: Container[] = [];
  if (!o.fresh) {
    const nd = o.agentsByDept?.length ?? o.departments ?? 2;
    const perOf = (d: number) => o.agentsByDept?.[d] ?? o.agentsPerDept ?? 2;
    const conductor = add('agent', id(1), 'Conductor', 'live', 'group:unassigned', 'Routes every request', { role: 'router' }, { builtin_key: 'conductor' });
    link(core, conductor, 'pillar');
    const sonnet = add('model', 'claude-sonnet-5-5', 'claude-sonnet-5-5', 'configured', 'group:cloud:models', 'Role: agent, deep', { roles: 'agent, deep' });
    const haiku = add('model', 'claude-haiku-5-5', 'claude-haiku-5-5', 'configured', 'group:cloud:models', 'Role: router, cheap', { roles: 'router, cheap' });
    link(conductor, haiku, 'uses');
    const conns = o.connectors ?? [
      { slug: 'attio', name: 'Attio', state: 'live' as const },
      { slug: 'gmail', name: 'Gmail', state: 'not_set_up' as const },
      { slug: 'stripe', name: 'Stripe', state: 'key_saved' as const },
    ];
    const connIds = conns.map((c) => add('connector', c.slug, c.name, c.state === 'key_saved' ? 'configured' : c.state, 'group:cloud:connectors', 'Connector', { kind: 'service' }));
    const ns = o.skills ?? 3;
    const sg = Math.max(1, o.skillGroups ?? 1);
    const skillIds: string[] = [];
    for (let i = 0; i < ns; i++) {
      const grp = `Sales / Group ${(i % sg) + 1}`;
      const gid = `group:skills:Sales/Group ${(i % sg) + 1}`;
      if (!groups.some((x) => x.id === gid)) g(gid, grp, 'container:workspace', 'group:skills', 2, ['skill']);
      skillIds.push(add('skill', `skill-${i + 1}`, `Skill ${i + 1}`, i % 4 === 3 ? 'configured' : 'live', gid, `Does skill ${i + 1}.`, { domain: 'Sales', group: `Group ${(i % sg) + 1}` }, { slug: `skill-${i + 1}` }));
    }
    let a = 10;
    for (let d = 0; d < nd; d++) {
      const did = id(100 + d);
      const label = d === 0 ? 'Sales' : d === 1 ? 'Ops' : `Department ${d + 1}`;
      const dep = add('department', did, label, 'live', 'group:departments', 'Department', { slug: label.toLowerCase() });
      link(core, dep, 'pillar');
      g(`group:department:${did}`, label, 'container:workspace', 'group:departments', 2, ['agent'], dep);
      const per = perOf(d);
      for (let i = 0; i < per; i++) {
        const name = d === 0 && i === 0 ? 'Rep' : d === 0 && i === 1 ? 'Closer' : d === 1 && i === 0 ? 'Planner' : `Agent ${d + 1}.${i + 1}`;
        const status = d === 0 && i === 1 ? 'not_set_up' : i % 5 === 4 ? 'off' : 'live';
        const ag = add('agent', id(a++), name, status, `group:department:${did}`, `${name} role`, { role: `${name} role`, tier: 'worker' });
        link(ag, dep, 'member_of');
        link(ag, sonnet, 'uses');
        if (skillIds.length) link(ag, skillIds[(a - 11) % skillIds.length], 'uses_skill');
        if (connIds.length) link(ag, connIds[(d + i) % connIds.length], 'uses');
      }
    }
    for (let p = 0; p < (o.people ?? 2); p++) {
      const per = add('person', `user-${p + 1}`, p === 0 ? 'Ada Founder' : `Person ${p + 1}`, 'live', 'group:people', p === 0 ? 'Owner' : 'Member', { role: p === 0 ? 'owner' : 'member' });
      if (nd > 0) link(per, `department:${id(100 + (p % nd))}`, 'member_of');
    }
    const nc = o.computers ?? 1;
    for (let c = 0; c < nc; c++) {
      const cid = id(900 + c);
      const cn = add('computer', cid, c === 0 ? 'Agent box' : `Machine ${c + 1}`, c === 0 ? 'off' : 'live', '', 'Cloud computer', { kind: 'Cloud computer' }, { container_id: `container:computer:${cid}` });
      containers.push({ id: `container:computer:${cid}`, kind: 'machine', label: c === 0 ? 'Agent box' : `Machine ${c + 1}`, members: [], node_id: cn });
      link(`agent:${id(10 + c)}`, cn, 'runs_on');
    }
    add('store', 'oe', 'OptimalEngine', 'configured', 'group:install:stores', 'Store', { where: 'This install', fake: 'yes' });
    link('store:oe', install, 'runs_on');
    add('store', 'storage', 'Media storage', 'live', 'group:cloud:stores', 'Store', { where: 'Cloud' });
    for (let i = 0; i < (o.daemons ?? 2); i++) {
      const dm = add('daemon', `job:d${i + 1}`, i === 0 ? 'Service links repair' : `Daemon ${i + 1}`, i === 0 ? 'configured' : 'live', 'group:install:daemons', 'Daemon', { 'job type': `d${i + 1}` });
      link(dm, install, 'runs_on');
      link(dm, pg, 'reads');
      link(dm, pg, 'delivers_to');
    }
  }
  if (o.problem) edges.push({ source: nodes.find((n) => n.kind === 'agent')!.id, target: 'computer:gone', kind: 'runs_on' });

  // Members, failing sources, pruning, containers (as the Go assembler does).
  const byId = new Map(groups.map((x) => [x.id, x]));
  for (const n of nodes) {
    const gid = n.data.group_id as string;
    if (gid && byId.has(gid)) byId.get(gid)!.members.push(n.id);
  }
  const SOURCE_GROUPS: Record<string, string[]> = {
    workspace: [],
    departments: ['group:departments'],
    agents: ['group:departments', 'group:unassigned'],
    people: ['group:people'],
    skills: ['group:skills'],
    connectors: ['group:cloud:connectors'],
    models: ['group:cloud:models'],
    computers: [],
    services: ['group:install:stores', 'group:install:daemons', 'group:cloud:stores'],
  };
  const failing = new Map((o.failing ?? []).map((f) => [f.registry, f.error]));
  for (const [reg, err] of failing) {
    for (const gid of SOURCE_GROUPS[reg] ?? []) {
      const x = byId.get(gid);
      if (x) {
        x.unavailable = err;
        for (const mid of x.members) {
          const i = nodes.findIndex((n) => n.id === mid);
          if (i >= 0) nodes.splice(i, 1);
        }
        x.members = [];
      }
    }
  }
  const alive = new Set(nodes.map((n) => n.id));
  const keptEdges = edges.filter((e) => alive.has(e.source) && alive.has(e.target));
  const kids = (gid: string) => groups.filter((x) => x.parent_id === gid && keep(x));
  const keep = (x: Group): boolean => x.members.length > 0 || x.unavailable !== null || x.node_id !== null || kids(x.id).length > 0;
  const kept = groups.filter(keep);
  const all: Container[] = [
    { id: 'container:workspace', kind: 'workspace', label: 'Acme', members: [], node_id: core },
    { id: 'container:install', kind: 'machine', label: 'This install', members: [], node_id: install },
    ...containers.sort((x, y) => x.label.localeCompare(y.label)),
    { id: 'container:cloud', kind: 'cloud', label: 'Cloud', members: [] },
  ];
  const outContainers: Container[] = [];
  for (const c of all) {
    c.members = kept.filter((x) => x.container_id === c.id && x.parent_id === null).map((x) => x.id);
    if (c.members.length === 0 && !c.node_id) continue;
    c.order = outContainers.length;
    outContainers.push(c);
  }
  const counts: Record<string, number> = {};
  for (const n of nodes) counts[n.kind] = (counts[n.kind] ?? 0) + 1;
  const owner = nodes.find((n) => n.kind === 'person' && (n.data.facts as Record<string, string>).role === 'owner')?.id ?? null;
  const conductorId = keptEdges.find((e) => e.source === core && e.kind === 'pillar' && e.target.startsWith('agent:'))?.target;
  const depts = keptEdges.filter((e) => e.source === core && e.kind === 'pillar' && e.target.startsWith('department:')).map((e) => e.target);
  const spine = [
    ...(owner ? [{ from: owner, to: [core] }] : []),
    ...(conductorId ? [{ from: core, to: [conductorId] }] : []),
    ...(depts.length ? [{ from: conductorId ?? core, to: depts }] : []),
  ];
  const problems = o.problem
    ? [{ code: 'dangling_edge', message: 'A runs on edge points at computer:gone, which is not in the system.', node_id: nodes.find((n) => n.kind === 'agent')!.id, edge: edges[edges.length - 1] }]
    : undefined;
  return {
    nodes,
    edges: keptEdges,
    meta: {
      view: 'blueprint',
      built_at: NOW,
      compiled_at: NOW,
      content_key: `k${nodes.length}-${keptEdges.length}`,
      counts,
      caps_hit: { contexts: false, edges: false, entities: false },
      stats: {},
      containers: outContainers,
      groups: kept,
      ...(problems ? { problems } : {}),
      operator_id: owner,
      spine,
      sources: Object.keys(SOURCE_GROUPS).map((r) =>
        failing.has(r) ? { registry: r, state: 'unavailable', rows: 0, error: failing.get(r), groups: SOURCE_GROUPS[r] } : { registry: r, state: 'ok', rows: 1, groups: SOURCE_GROUPS[r] },
      ),
    },
  };
}

/**
 * W08-26: the GladOS capture's counts (130 components, 16 agents, 4 daemons,
 * 2 machines) in six departments, for the parity runs. Deterministic.
 */
export function blueprint130(): BlueprintFixture {
  return buildBlueprint({
    agentsByDept: [4, 3, 3, 2, 2, 1],
    skills: 76,
    skillGroups: 8,
    people: 4,
    computers: 1,
    daemons: 4,
    connectors: Array.from({ length: 17 }, (_, i) => ({ slug: `conn-${i + 1}`, name: `Connector ${i + 1}`, state: (['live', 'live', 'key_saved', 'not_set_up'] as const)[i % 4] })),
  });
}

/** The 300-node perf fixture (§8 U06). */
export function blueprint300(): BlueprintFixture {
  return buildBlueprint({ departments: 6, agentsPerDept: 15, skills: 120, skillGroups: 12, people: 30, computers: 4, daemons: 20, connectors: Array.from({ length: 25 }, (_, i) => ({ slug: `conn-${i + 1}`, name: `Connector ${i + 1}`, state: (['live', 'key_saved', 'error', 'not_set_up'] as const)[i % 4] })) });
}
