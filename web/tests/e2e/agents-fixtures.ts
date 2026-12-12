import { settingsState } from './mocks/settings';
import { withAgents, type AgentsMockOptions } from './mocks/agents';
import type { MockApiOptions } from './mock-api';

/** M05 e2e worlds: departments in Settings, agents in the agents mock. */
export const DEPTS = [
  { id: 'dept-growth', name: 'Growth', slug: 'growth', tagline: null, colour_token: 'chart-1', position: 0, refs: 0 },
  { id: 'dept-ops', name: 'Ops', slug: 'ops', tagline: null, colour_token: 'chart-2', position: 1, refs: 0 },
];

export const TEAM: NonNullable<AgentsMockOptions['agents']> = [
  { id: 'agent-ada', slug: 'ada', name: 'Ada', role: 'Head of growth', department_id: 'dept-growth', tools: [['agents_list', 'read'], ['agents_demo_write', 'write'], ['agents_demo_send', 'send'], ['agents_demo_unset', 'read']] },
  { id: 'agent-bo', slug: 'bo', name: 'Bo', role: 'Copywriter', department_id: 'dept-growth', reports_to: 'agent-ada' },
  { id: 'agent-cy', slug: 'cy', name: 'Cy', role: 'Researcher', department_id: 'dept-growth', reports_to: 'agent-bo' },
  { id: 'agent-di', slug: 'di', name: 'Di', role: 'Analyst', department_id: 'dept-ops', reports_to: 'agent-cy' },
  { id: 'agent-ed', slug: 'ed', name: 'Ed', role: 'Night shift', state: 'paused' },
];

export function team(agents: AgentsMockOptions = {}, base: MockApiOptions = {}): MockApiOptions {
  const state = settingsState();
  state.departments = DEPTS.map((d) => ({ ...d }));
  return withAgents({ agents: TEAM, ...agents }, { fakes: ['llm'], ...base, settings: { state, fakeLlm: true } });
}
