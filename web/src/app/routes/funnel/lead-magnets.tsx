import { createFileRoute } from '@tanstack/react-router';
import { LeadMagnetsScreen } from '@/modules/funnel/lead-magnets';

/** `/funnel/lead-magnets` (M04 §3.8): the register of pages and magnets; captures come from Trakyo. */
export const Route = createFileRoute('/funnel/lead-magnets')({
  staticData: { connections: ['trakyo'] },
  component: LeadMagnetsScreen,
});
