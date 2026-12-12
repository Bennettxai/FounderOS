import { createFileRoute } from '@tanstack/react-router';
import { JourneysScreen } from '@/modules/funnel/journeys';

/** `/funnel/journeys` (M04 §3.6): every active journey, filterable; `?lead=` opens the journey sheet. */
export const Route = createFileRoute('/funnel/journeys')({
  staticData: { connections: ['attio', 'gohighlevel', 'trakyo'] },
  component: JourneysScreen,
});
