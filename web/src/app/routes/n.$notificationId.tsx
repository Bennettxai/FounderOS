import * as React from 'react';
import { createFileRoute, useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Page } from '@/components/ui/page';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { NOTIFICATIONS_KEY } from '@/lib/notifications';
import { notificationTarget } from '@/modules/notifications/api';

/**
 * /n/:id (W14-24): where a push notification's tap lands. It asks the server
 * for the notification's target (the caller's own only, a same-origin path,
 * and it marks it read) and replaces this location with it. Upstream's push
 * payload names "/" for every FounderOS notification, so the SW can't open
 * the target itself.
 */
export const Route = createFileRoute('/n/$notificationId')({
  staticData: { connections: [] },
  component: NotificationHop,
});

function NotificationHop() {
  const { notificationId } = Route.useParams();
  const router = useRouter();
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true;
    notificationTarget(notificationId).then(
      (href) => {
        if (!live) return;
        void qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
        void router.navigate({ href, replace: true });
      },
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [notificationId, router, qc]);
  return (
    <Page data-testid="notification-hop">
      {error ? (
        <div className="flex flex-col items-start gap-3">
          <p className="m-0 text-body text-g-ink">{error}</p>
          <Button variant="outline" className="min-h-11" onClick={() => void router.navigate({ to: '/notifications', replace: true })}>
            See all notifications
          </Button>
        </div>
      ) : (
        <p className="m-0 flex items-center gap-2 text-body text-g-muted" role="status">
          <Spinner size="sm" /> Opening
        </p>
      )}
    </Page>
  );
}
