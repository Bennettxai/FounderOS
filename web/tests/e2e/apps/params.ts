import type { MockApiOptions } from '../mock-api';
import { mockComputer, withCompute } from '../mocks/compute';
import { withSkills } from '../mocks/skills';
import { withStudio } from '../mocks/studio';
import { TREE } from '../skills-tree-seed';

/**
 * Ids and mock worlds for routes with params, so each id exists: the ones the
 * W03 harness uses (tests/visual/routes.ts). That file can't be imported here:
 * it points the mocks at a dead port.
 */
const STUDIO_LIBRARY = withStudio({ fixture: 'library', deps: { glassjaw: 'key_saved' } }, { fakes: ['llm', 'miosa', 'zernio', 'apify', 'oe', 'drive', 'worker'] } as MockApiOptions);

export const PARAM_ROUTES: Record<string, { path: string; api?: MockApiOptions }> = {
  '/studio/t/$threadId': { path: '/studio/t/00000000-0000-4000-8000-000000000999', api: STUDIO_LIBRARY },
  '/studio/library/styles/$id': { path: '/studio/library/styles/st-talk', api: STUDIO_LIBRARY },
  '/studio/videos/$id': { path: '/studio/videos/e-austin', api: STUDIO_LIBRARY },
  '/skills/$slug': { path: '/skills/pitch', api: withSkills(TREE) },
  '/compute/$computerId': { path: '/compute/cmp1', api: withCompute({ source: 'not_set_up', computers: [mockComputer({ id: 'cmp1', name: 'Edit desk', status: 'stopped' })] }) },
  '/usage/spend/$by/$key': { path: '/usage/spend/model/claude-sonnet-5-5' },
  '/approvals/$approvalId': { path: '/approvals/ap-post' },
  '/n/$notificationId': { path: '/n/n-visual' },
  '/join/$token': { path: '/join/e2e-invite-token' },
};

/** The URL and mock world a route pattern loads; null when a param route has no known id. */
export function visit(pattern: string): { path: string; api?: MockApiOptions } | null {
  return PARAM_ROUTES[pattern] ?? (pattern.includes('$') ? null : { path: pattern });
}
