import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useRouter } from '@tanstack/react-router';
import { z } from 'zod';
import { safeRedirect, SESSION_KEY } from '@/lib/session';
import { MFA_KEY } from '@/lib/mfa';
import { WORKSPACES_KEY } from '@/lib/workspaces';
import { MfaSetup } from '@/modules/settings/security/mfa-setup';
import { BrandMark } from '../shell/brand-mark';

/**
 * `/mfa?redirect=` (W01-SEC-06b, master D26): set up two-step sign-in. The
 * server's 403 mfa_required names this page (error.setup), and the root guard
 * sends an owner or admin without a factor here before any workspace route.
 */
export const Route = createFileRoute('/mfa')({
  validateSearch: z.object({ redirect: z.string().optional().catch(undefined) }),
  // Account routes only; no connection is read.
  staticData: { connections: [] },
  component: MfaRoute,
});

function MfaRoute() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { redirect } = Route.useSearch();
  return (
    <MfaSetup
      mark={<BrandMark size={32} />}
      onDone={async () => {
        // Workspace reads refused with mfa_required before now are dropped, so the frame reads them afresh.
        queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] && q.queryKey[0] !== MFA_KEY[0] && q.queryKey[0] !== WORKSPACES_KEY[0] });
        const back = safeRedirect(redirect);
        await router.navigate({ href: back && !back.startsWith('/mfa') ? back : '/', replace: true });
      }}
    />
  );
}
