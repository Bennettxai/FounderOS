import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Skeleton } from '@/components/ui/skeleton';
import { SettingsCard } from '@/components/settings';
import { useSession } from '@/lib/session';
import { membersQuery } from './api';
import { parseRole, type Role } from './model';

/** The viewer's role in the current workspace, from the members list. */
export function useViewerRole(): { role: Role | null; userId: string | null; isPending: boolean } {
  const session = useSession();
  const members = useQuery(membersQuery);
  const userId = session.data?.user.id ?? null;
  const me = members.data?.find((m) => m.user_id === userId);
  return { role: parseRole(me?.role), userId, isPending: members.isPending || session.isPending };
}

// The Set up link contract is M10's (web/src/modules/connections/public.ts).
export { BoardSetupLink as DocsSetupLink, SetupLink, setupHrefFor } from '@/modules/connections/public';

/** The loading state of a tab: skeleton rows in the form layout. */
export function TabLoading({ title, rows = 4 }: { title: string; rows?: number }) {
  return (
    <SettingsCard title={title}>
      <div data-testid="settings-loading" className="flex flex-col gap-3">
        <Skeleton lines={rows} />
      </div>
    </SettingsCard>
  );
}

/** The error state of a tab: the real error and Retry; the form stays off. */
export function TabError({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <SettingsCard title={title}>
      <ErrorLine
        live
        action={
          <Button size="sm" variant="ghost" onClick={onRetry}>
            Retry
          </Button>
        }
      >
        {error instanceof Error ? error.message : String(error)}
      </ErrorLine>
    </SettingsCard>
  );
}

/** A value that is not reported renders as its absence, never 0. */
export function Absent({ children = 'Not reported' }: { children?: React.ReactNode }) {
  return <span className="text-g-muted">{children}</span>;
}
