/**
 * What other modules use from M04 Funnel (Home, M01, reads these):
 *
 * - `funnelOverviewQuery(params?)`: GET /funnel/overview (stage counts, the
 *   stats, Push now and Save now with reasons). 503 not_configured until a
 *   CRM is keyed; Home shows Not set up with the Set up link then.
 * - `funnelStatusQuery`: GET /funnel/status, the Attio, GoHighLevel and
 *   Trakyo chips with their honest states.
 * - `FUNNEL_TABS`: the five tab routes.
 */
import { overviewQuery, statusQuery, type OverviewQuery } from './api';

export { FUNNEL_TABS } from './model';
export type { AttentionItem, Overview as FunnelOverview, SourceStatus as FunnelSourceStatus } from './api';

export const funnelOverviewQuery = (p: Partial<OverviewQuery> = {}) =>
  overviewQuery({ period: p.period ?? '90d', grain: p.grain ?? 'weekly', compare: p.compare ?? 'previous', lane: p.lane ?? 'all' });

export const funnelStatusQuery = statusQuery(false);
