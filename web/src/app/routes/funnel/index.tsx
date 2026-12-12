import { createFileRoute } from '@tanstack/react-router';
import { OverviewScreen } from '@/modules/funnel/overview';

/**
 * `/funnel`: Overview (M04 §3.4): where leads are, what moved, who needs a
 * push or a save. The frame's loader prefetches the source states; the
 * overview reads only once a CRM is usable (or with ?sample=1).
 */
export const Route = createFileRoute('/funnel/')({
  staticData: { connections: ['attio', 'gohighlevel', 'trakyo'] },
  component: OverviewScreen,
});
