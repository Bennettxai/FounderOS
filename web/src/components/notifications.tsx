'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Avatar } from '@/components/ui/avatar';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { cn } from '@/lib/utils';

/**
 * Notifications block (SPEC §15.2.8): a bell with a live unread dot and a
 * float-glass inbox grouped by day. Unread rows carry an accent dot.
 */
export type Notification = {
  id: string;
  title: string;
  body?: string;
  /** ISO timestamp. */
  time: string;
  read: boolean;
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'err';
  /** Who it's from: any node (an agent's animated face, an image), drawn in the kit's small avatar frame beside the row. */
  avatar?: React.ReactNode;
};

export type NotificationsProps = {
  notifications: Notification[];
  onOpen?: (n: Notification) => void;
  onMarkAllRead?: () => void;
  now?: Date;
  locale?: string;
  /** Render the inbox inline instead of in a popover (previews, a full page). */
  inline?: boolean;
  /** Where the list stands; `loading` and `error` never claim "all caught up". */
  state?: 'ready' | 'loading' | 'error';
  error?: string | null;
  onRetry?: () => void;
};

const DOT = { neutral: 'bg-g-muted', accent: 'bg-g-accent shadow-[0_0_6px_var(--gl-glow)]', ok: 'bg-g-ok', warn: 'bg-g-warn', err: 'bg-g-err' } as const;

function group(list: Notification[], now: Date, locale?: string) {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = day(now);
  // calendar arithmetic, not today − 24 h: a day is 23 or 25 hours across a DST change
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const groups = new Map<string, Notification[]>();
  for (const n of [...list].sort((a, b) => b.time.localeCompare(a.time))) {
    const t = day(new Date(n.time));
    const label = t === today ? 'Today' : t === yesterday ? 'Yesterday' : new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(new Date(n.time));
    groups.set(label, [...(groups.get(label) ?? []), n]);
  }
  return [...groups.entries()];
}

function Inbox({ notifications, onOpen, onMarkAllRead, now: nowProp, locale, state = 'ready', error, onRetry }: NotificationsProps) {
  // Day groups and times depend on the clock, time zone and locale, which differ between the server and the
  // browser: unless both `now` and `locale` are given, they render after mount so hydration matches.
  const [clientNow, setClientNow] = React.useState<Date | null>(null);
  React.useEffect(() => setClientNow(new Date()), []);
  const now = nowProp && locale ? nowProp : clientNow ? (nowProp ?? clientNow) : null;
  const unread = notifications.filter((n) => !n.read).length;
  const time = (iso: string) => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  return (
    <div data-slot="notifications" className="flex w-full flex-col">
      <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-1">
        <span className="text-[13.5px] font-medium text-g-ink">Notifications{unread ? <span className="ms-1.5 text-faint tabular-nums text-g-muted">{unread} unread</span> : null}</span>
        {onMarkAllRead && unread && state === 'ready' ? (
          <Button size="sm" variant="ghost" onClick={onMarkAllRead}>
            <CheckCheck className="size-3.5" /> Mark all read
          </Button>
        ) : null}
      </div>
      {state === 'loading' || (notifications.length && !now) ? (
        <p role="status" className="m-0 px-3 py-6 text-center text-cap text-g-muted">
          Loading notifications
        </p>
      ) : state === 'error' ? (
        <Empty kind="error" inline>
          <EmptyHeader>
            <EmptyTitle>Couldn&apos;t load notifications</EmptyTitle>
            {error ? <EmptyDescription>{error}</EmptyDescription> : null}
          </EmptyHeader>
          {onRetry ? (
            <EmptyContent>
              <Button size="sm" onClick={onRetry}>
                Retry
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : notifications.length && now ? (
        <ScrollArea className="max-h-96">
          {group(notifications, now, locale).map(([label, list]) => (
            <div key={label} className="flex flex-col pb-2">
              <p className="m-0 px-3 py-1 text-faint uppercase tracking-wider text-g-muted">{label}</p>
              {list.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onOpen?.(n)}
                  className="relative flex w-full gap-3 rounded-input px-3 py-2 text-start outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus"
                >
                  <span aria-hidden className={cn('mt-1.5 size-1.5 flex-none rounded-full', n.read ? 'bg-transparent' : DOT[n.tone ?? 'accent'], !n.read && 'glass-breathe-3')} />
                  {n.avatar ? (
                    <Avatar size="sm" className="-ms-1">
                      <span data-slot="avatar-node" className="flex size-full items-center justify-center overflow-hidden rounded-[inherit]">
                        {n.avatar}
                      </span>
                    </Avatar>
                  ) : null}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className={cn('text-[13px]', n.read ? 'text-g-muted' : 'text-g-ink')}>
                      {n.title}
                      {!n.read ? <span className="sr-only"> (unread)</span> : null}
                    </span>
                    {n.body ? <span className="line-clamp-2 text-faint text-g-muted">{n.body}</span> : null}
                  </span>
                  <time className="flex-none text-faint tabular-nums text-g-muted">{time(n.time)}</time>
                </button>
              ))}
            </div>
          ))}
        </ScrollArea>
      ) : (
        <Empty inline>
          <EmptyHeader>
            <EmptyMedia>
              <Bell />
            </EmptyMedia>
            <EmptyTitle>You&apos;re all caught up</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}

export function Notifications(props: NotificationsProps) {
  const unread = props.notifications.filter((n) => !n.read).length;
  if (props.inline) return <Inbox {...props} />;
  return (
    <Popover>
      <PopoverTrigger render={<Button size="icon-sm" variant="ghost" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} className="relative" />}>
        <Bell />
        {unread ? <span key={unread} aria-hidden className="absolute end-1.5 top-1.5 size-1.5 rounded-full bg-g-accent shadow-[0_0_6px_var(--gl-glow)] glass-breathe-3" /> : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-2">
        <Inbox {...props} />
      </PopoverContent>
    </Popover>
  );
}
