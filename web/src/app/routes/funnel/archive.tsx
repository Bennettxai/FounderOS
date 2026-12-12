import { createFileRoute } from '@tanstack/react-router';
import { ArchiveScreen } from '@/modules/funnel/journeys';

/** `/funnel/archive` (M04 §3.7): journeys decayed past 90 quiet days, and Closed Lost. */
export const Route = createFileRoute('/funnel/archive')({
  staticData: { connections: ['attio', 'gohighlevel'] },
  component: ArchiveScreen,
});
