import { createFileRoute, redirect } from '@tanstack/react-router';
import { landingTarget } from '@/modules/apps/landing';
import { appsStateQuery } from '@/modules/apps/api';
import { isPhoneNow } from '@/app/frame/phone/use-phone';

/**
 * / (P-apps.md §7, CR42): a redirect to the landing, keeping the search
 * string. FOS_LANDING=work (the default) goes to /work, home to /home; the
 * server reports it at GET /api/v1/fos/apps/state. /?sample=1 always goes to
 * /home?sample=1 (a Home-only parameter), and a phone goes to /home, W14's
 * glance (Q-P-2). Module URLs don't change (Q-P-1).
 */
export const Route = createFileRoute('/')({
  beforeLoad: async ({ context, location }) => {
    const search = location.searchStr ?? '';
    let landing: 'work' | 'home' | null = null;
    if (!isPhoneNow() && !/[?&]sample=1(&|$)/.test(search)) {
      try {
        landing = (await context.queryClient.ensureQueryData(appsStateQuery)).landing;
      } catch {
        landing = null; // no answer (no workspace yet, offline): the default
      }
    }
    throw redirect({ href: landingTarget({ search, phone: isPhoneNow(), landing }), replace: true });
  },
});
