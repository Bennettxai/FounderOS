import { createFileRoute } from '@tanstack/react-router';
import { AttributionScreen } from '@/modules/funnel/attribution';

/** `/funnel/attribution` (M04 §3.5): which content and channels made the money (Trakyo). */
export const Route = createFileRoute('/funnel/attribution')({
  staticData: { connections: ['trakyo'] },
  component: AttributionScreen,
});
