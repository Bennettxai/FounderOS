// The Skills tree seed on its own: no runtime Playwright import, so the flicker
// harness (and the packaged app's run of it) can share it without loading
// @playwright/test a second time.
import type { SkillsMockOptions } from './mocks/skills';

/** The seed the Skills tree, list and page specs share (M08-U02 to U04). */
export const TREE: SkillsMockOptions = {
  departments: [
    { id: 'd-sales', name: 'Sales', colour_token: 'chart-2' },
    { id: 'd-ops', name: 'Ops' },
  ],
  agents: [
    { id: 'agent-rep', name: 'Rep', department_id: 'd-sales', tier: 'lead' },
    { id: 'agent-closer', name: 'Closer', department_id: 'd-sales' },
    { id: 'agent-ops', name: 'Operator', department_id: 'd-ops' },
  ],
  skills: [
    { slug: 'pitch', description: 'Pitch the offer on a call.', group: 'Sales/Calls', runs: 4 },
    { slug: 'research', description: 'Research the prospect first.', group: 'Sales/Research' },
    { slug: 'invoice', description: 'Send the invoice.', group: 'Finance/Billing' },
    { slug: 'lonely', description: 'Nobody uses this one yet.', group: 'Ops/Admin', status: 'draft' },
  ],
  links: [
    ['agent-rep', 'pitch'],
    ['agent-ops', 'invoice'],
  ],
  deps: [['pitch', 'research']],
};
