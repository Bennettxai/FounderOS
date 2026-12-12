import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { PanelLeft, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Muted } from '@/components/ui/typography';
import { briefQuery, threadsQuery, type ThreadRow } from './api';
import { BriefLines } from './cards';
import { useNarrow } from './landing';
import { StudioErrorLine } from './states';

const PREF = 'fos-studio-chats-open';

/** The history column's open state: a per-viewer preference (W09-03), read and written in try/catch. */
export function useHistoryOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = React.useState(() => {
    try {
      return window.localStorage.getItem(PREF) === '1';
    } catch {
      return false;
    }
  });
  const set = React.useCallback((o: boolean) => {
    setOpen(o);
    try {
      window.localStorage.setItem(PREF, o ? '1' : '0');
    } catch {
      // Storage can be blocked; the column still opens for this visit.
    }
  }, []);
  return [open, set];
}

const GROUPS = ['Today', 'Yesterday', '7 days', '30 days', 'Older'] as const;

/** Today, Yesterday, 7 days, 30 days or Older, by the last message. */
export function threadGroup(iso: string | null | undefined, now = Date.now()): (typeof GROUPS)[number] {
  if (!iso) return 'Older';
  const t = Date.parse(iso);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const day = 24 * 3600 * 1000;
  if (t >= start.getTime()) return 'Today';
  if (t >= start.getTime() - day) return 'Yesterday';
  if (t >= start.getTime() - 7 * day) return '7 days';
  if (t >= start.getTime() - 30 * day) return '30 days';
  return 'Older';
}

/**
 * The chat area (W09-03): the history column, closed by default, opening
 * to 248 px from Show chats at the top left (a 300 px slide-over below
 * 900 px), then the chat itself.
 */
export function ChatLayout({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useHistoryOpen();
  const narrow = useNarrow(899);
  const showing = open && !narrow;
  return (
    <div className="grid min-w-0 gap-y-5" style={{ gridTemplateColumns: showing ? '248px minmax(0, 1fr)' : '0 minmax(0, 1fr)' }} data-testid="studio-chat-grid" data-open={showing ? '' : undefined}>
      <aside className={showing ? 'col-start-1 row-start-1 min-w-0' : 'hidden'} data-layout="studio-chat.history" data-region="studio.chat.history" data-testid="chat-history" aria-label="Studio chats">
        {showing ? <HistoryColumn /> : null}
      </aside>
      {narrow ? (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="left" size={300} closeLabel="Close" data-testid="chat-history-sheet">
            {open ? <HistoryColumn /> : null}
          </SheetContent>
        </Sheet>
      ) : null}
      <div className="relative col-start-2 row-start-1 flex min-w-0 flex-col gap-3" data-layout="studio-chat.main" data-region="studio.chat.main">
        <div className="flex items-center">
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Button size="icon-sm" variant="outline" aria-label={open ? 'Hide chats' : 'Show chats'} aria-pressed={open} onClick={() => setOpen(!open)} data-testid="show-chats">
                <PanelLeft />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{open ? 'Hide chats' : 'Show chats'}</TooltipContent>
          </Tooltip>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * The history column (W09-05): the Needs-you brief on top, then the chats by
 * Today, Yesterday, 7 days, 30 days and Older, with search, scrolling inside
 * its own card.
 */
function HistoryColumn() {
  const brief = useQuery(briefQuery);
  const threads = useQuery(threadsQuery());
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as { threadId?: string };
  const [q, setQ] = React.useState('');
  const onItem = (it: { ref: { kind: string; id: string } }) => {
    if (it.ref.kind === 'edit') void navigate({ to: '/studio/videos/$id', params: { id: it.ref.id } });
    else if (it.ref.kind === 'run' || it.ref.kind === 'request') void navigate({ to: '/studio/queue' });
    else if (it.ref.kind === 'slot') void navigate({ to: '/studio/calendar' });
  };
  const term = q.trim().toLowerCase();
  const rows = (threads.data?.items ?? []).filter((t) => !t.archived_at && (!term || `${t.title} ${t.preview}`.toLowerCase().includes(term)));
  const grouped = GROUPS.map((g) => ({ g, rows: rows.filter((t) => threadGroup(t.last_message_at) === g) })).filter((x) => x.rows.length);
  return (
    <Card padding="sm" className="flex flex-col gap-3" data-testid="history-column">
      <section aria-label="Needs you" className="flex flex-col gap-1.5" data-testid="needs-you">
        <span className="text-cap uppercase tracking-wider text-g-muted">Needs you</span>
        {brief.isPending ? <Skeleton lines={2} /> : brief.error ? <StudioErrorLine error={brief.error} onRetry={() => void brief.refetch()} /> : <BriefLines brief={brief.data!} onItem={onItem} />}
      </section>
      <div className="relative">
        <Search className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-g-muted" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" aria-label="Search chats" className="ps-8" data-testid="history-search" />
      </div>
      <ScrollArea className="h-[calc(100vh-230px)]" data-testid="recent-threads">
        {threads.isPending ? (
          <Skeleton lines={3} />
        ) : threads.error ? (
          <StudioErrorLine error={threads.error} onRetry={() => void threads.refetch()} />
        ) : grouped.length ? (
          <div className="flex flex-col gap-3 pe-2">
            {grouped.map(({ g, rows: list }) => (
              <section key={g} aria-label={g} className="flex flex-col gap-1" data-testid="thread-group" data-group={g}>
                <span className="text-faint text-g-muted">{g}</span>
                <ItemGroup>
                  {list.map((t) => (
                    <ThreadItem key={t.thread_id} t={t} current={params.threadId === t.thread_id} />
                  ))}
                </ItemGroup>
              </section>
            ))}
          </div>
        ) : (
          <Muted data-testid="no-threads">{term ? 'No chat matches.' : 'No chats yet. Ask Studio about a video, your footage or the queue.'}</Muted>
        )}
      </ScrollArea>
    </Card>
  );
}

function ThreadItem({ t, current }: { t: ThreadRow; current: boolean }) {
  const navigate = useNavigate();
  return (
    <Item size="sm" selected={current} onClick={() => void navigate({ to: '/studio/t/$threadId', params: { threadId: t.thread_id } })} data-testid="thread-row">
      <ItemContent>
        <ItemTitle className="flex items-center gap-2">
          <span className="truncate">{t.title || 'New chat'}</span>
          {t.unread ? (
            <Badge size="xs" tone="accent" data-testid="thread-unread">
              {t.unread}
            </Badge>
          ) : null}
        </ItemTitle>
        <ItemDescription className="truncate">{t.preview}</ItemDescription>
      </ItemContent>
    </Item>
  );
}
