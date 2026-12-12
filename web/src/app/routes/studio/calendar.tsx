import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { CalendarScreen } from '@/modules/studio/calendar';
import { PhoneAgenda } from '@/modules/studio/phone/agenda';
import { usePhone } from '@/app/frame/phone/use-phone';

/** /studio/calendar?month=YYYY-MM&idea=: Calendar and ideas (M02 §3.14). */
export const Route = createFileRoute('/studio/calendar')({
  validateSearch: z.object({
    month: z.string().regex(/^\d{4}-\d{2}$/).optional().catch(undefined),
    idea: z.string().max(80).optional().catch(undefined),
  }),
  staticData: { connections: ['zernio', 'apify'] },
  component: CalendarRoute,
});

function CalendarRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  // W14-14: on a phone the calendar is an agenda from today.
  if (usePhone()) return <PhoneAgenda />;
  return (
    <CalendarScreen
      month={search.month}
      idea={search.idea}
      onMonth={(month) => void navigate({ search: (s) => ({ ...s, month }), replace: true })}
      onIdea={(idea) => void navigate({ search: (s) => ({ ...s, idea }) })}
    />
  );
}
