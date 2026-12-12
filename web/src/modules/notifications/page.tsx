import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CheckCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { NOTIFICATIONS_KEY, notificationsQuery, type Notification } from '@/lib/notifications';
import { notificationPath } from '@/pwa/types';
import { useOnline } from '@/pwa/runtime';
import { cn } from '@/lib/utils';
import { markAllRead, markRead } from './api';

/**
 * /notifications (W14-10; W14 §4.3): upstream's list, newest first, with mark
 * read and mark all read. Tapping one goes to its target through /n/<id>.
 * The desktop keeps the bell's sheet and gains this page.
 */

function stamp(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toDateString() === today.toDateString() ? t : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${t}`;
}

export function NotificationsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const q = useQuery(notificationsQuery);
  const list = React.useMemo(() => [...(q.data ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at)), [q.data]);
  const unread = list.filter((n) => !n.is_read).length;

  const setRead = (ids: string[] | 'all') =>
    qc.setQueryData<Notification[]>(notificationsQuery.queryKey, (cur) => cur?.map((n) => (ids === 'all' || ids.includes(n.id) ? { ...n, is_read: true } : n)));

  const one = async (n: Notification) => {
    setRead([n.id]);
    try {
      await markRead(n.id);
    } catch (err) {
      toast.error("Couldn't mark it read", { description: err instanceof Error ? err.message : String(err) });
    }
    void qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
  };
  const all = async () => {
    setRead('all');
    try {
      await markAllRead();
    } catch (err) {
      toast.error("Couldn't mark everything read", { description: err instanceof Error ? err.message : String(err) });
    }
    void qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
  };

  return (
    <Page data-testid="notifications-page" className="max-w-[760px]">
      <PageHeader
        title="Notifications"
        caption={q.data ? (unread ? `${unread} unread` : 'All read') : '—'}
        actions={
          <Button variant="outline" size="sm" className="min-h-11" onClick={() => void all()} disabled={!unread || !online} data-testid="notifications-read-all">
            <CheckCheck className="size-4" /> Mark all read
          </Button>
        }
      />
      {!online && q.data ? (
        <p className="m-0 text-cap text-g-muted" data-testid="notifications-last-updated">
          Last updated {stamp(new Date(q.dataUpdatedAt).toISOString())}
        </p>
      ) : null}
      {q.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : q.error && !q.data ? (
        <p className="m-0 text-body text-g-err">{q.error.message}</p>
      ) : list.length ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="notifications-list">
          {list.map((n) => (
            <li key={n.id} className="glass-convex flex items-stretch gap-1 rounded-card bg-g-card" data-testid="notification-row" data-read={n.is_read ? '' : undefined}>
              <button type="button" className="flex min-h-14 min-w-0 flex-1 gap-3 rounded-card px-4 py-3 text-start outline-none focus-visible:glass-focus" onClick={() => void navigate({ href: notificationPath(n.id) })} data-testid="notification-open">
                <span aria-hidden className={cn('mt-2 size-2 flex-none rounded-full', n.is_read ? 'bg-transparent' : 'bg-g-accent shadow-[0_0_6px_var(--gl-glow)]')} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className={cn('text-body', n.is_read ? 'text-g-muted' : 'text-g-ink')}>
                    {n.title}
                    {!n.is_read ? <span className="sr-only"> (unread)</span> : null}
                  </span>
                  {n.body ? <span className="line-clamp-2 text-cap text-g-muted">{n.body}</span> : null}
                  <time className="text-faint tabular-nums text-g-dim">{stamp(n.created_at)}</time>
                </span>
              </button>
              {!n.is_read ? (
                <Button variant="ghost" size="sm" className="my-auto me-1 min-h-11 flex-none" onClick={() => void one(n)} disabled={!online} data-testid="notification-mark-read">
                  Mark read
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 py-6 text-center text-body text-g-muted" data-testid="notifications-empty">
          You&apos;re all caught up.
        </p>
      )}
    </Page>
  );
}
