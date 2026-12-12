/**
 * What other modules use from M08 Skills (spec/modules/M08-skills.md §3.6):
 *
 * - `<AgentSkills agentId skills canManage />`: the agent sheet's skills
 *   section (linked skills as chips with their pinned version, link and
 *   unlink); `skills` is the agent's `skills` array from GET /agents/:id.
 * - `skillsKeys`: the Query keys (all start with 'skills'; the skills graph
 *   is ['graph', 'skills']).
 */
export { AgentSkills, agentSkillItems, type AgentSkillItem } from './agent-skills';
export { skillsKeys } from './api';

import { registerCommand } from '@/lib/commands';

// Cmd K actions (M07 §3.6): this file loads with the agent sheet, so at startup.
registerCommand({ id: 'skills.new', label: 'New skill', keywords: ['create skill', 'skill builder', 'propose skill'], group: 'Skills', run: (go) => go('/skills/new') });
registerCommand({ id: 'skills.import', label: 'Import skills', keywords: ['skill folder', 'SKILL.md', 'import'], group: 'Skills', run: (go) => go('/skills/import') });
