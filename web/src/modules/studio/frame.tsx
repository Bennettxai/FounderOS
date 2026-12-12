import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Outlet, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { EllipsisVertical } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Page, PageBody } from '@/components/ui/page';
import { PillNav, type PillNavItem } from '@/components/ui/pill-nav';
import { Progress } from '@/components/ui/progress';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { toast } from '@/components/ui/toast';
import { setDockThread } from '@/modules/agents/public';
import { queueQuery, threadsQuery, workersQuery, type QueueView } from './api';
import { registerStudioRenderers } from './cards';
import { SettingsSheet } from './sheets/settings';
import { ShootSheet } from './sheets/shoot';
import { TeamSheet } from './sheets/team';
import { ThreadsSheet } from './sheets/threads';
import { TrackerSheet } from './sheets/tracker';
import { Forbidden, atLeast, useStudioRole, type Role } from './states';
import { useSheet, type StudioSearch } from './nav';

export { useSheet, type StudioSearch } from './nav';

registerStudioRenderers();

/** The tabs (W09-01), in GladOS's order; Footage is manager+ as in 2.0. */
export const TABS: { id: StudioTab; label: string; href: string; min: Role }[] = [
  { id: 'chat', label: 'Chat', href: '/studio', min: 'member' },
  { id: 'library', label: 'Library', href: '/studio/library', min: 'member' },
  { id: 'calendar', label: 'Calendar', href: '/studio/calendar', min: 'member' },
  { id: 'footage', label: 'Footage', href: '/studio/footage', min: 'manager' },
  { id: 'queue', label: 'Queue', href: '/studio/queue', min: 'member' },
];
export type StudioTab = 'chat' | 'library' | 'calendar' | 'footage' | 'queue';

export function activeTab(path: string): StudioTab | '' {
  if (path.startsWith('/studio/queue')) return 'queue';
  if (path.startsWith('/studio/library')) return 'library';
  if (path.startsWith('/studio/footage')) return 'footage';
  if (path.startsWith('/studio/calendar')) return 'calendar';
  if (path === '/studio' || path === '/studio/' || path.startsWith('/studio/t/')) return 'chat';
  return '';
}

/** The parity screen a tab is measured as (W16 records). */
const SCREEN: Partial<Record<StudioTab, string>> = { chat: 'studio-chat', library: 'studio-library', queue: 'studio-queue' };

/**
 * The Studio frame (W09-01, W09-02): "Studio" and its pill tabs (Chat,
 * Library, Calendar, Footage, Queue) in one row with the page actions at its
 * right end; Team, Tracker and Settings stay in the overflow menu as sheets.
 * Library, Calendar and Footage carry the queue bar under the tabs.
 */
export function StudioFrame() {
  const path = useLocation({ select: (l) => l.pathname });
  const navigate = useNavigate();
  const sheet = useSheet();
  const { role } = useStudioRole();
  const tab = activeTab(path);
  const chats = atLeast(role, 'manager');
  useStudioKeys(tab === 'chat', chats);
  const unread = useQuery({ ...threadsQuery(), enabled: chats, select: (d) => d.items.reduce((n, t) => n + (t.unread || 0), 0) });
  const queue = useQuery({ ...queueQuery, refetchInterval: 15_000 });
  const tabs = TABS.filter((t) => !role || atLeast(role, t.min) || t.id === tab);
  const go = React.useCallback((href: string) => void navigate({ to: href }), [navigate]);
  // W09-01's keys 1 to 5 are not wired: SPEC §7.3 gives digits 1 to 9 to the sidebar everywhere (frame.spec.ts). BLOCKERS.md.
  const q = queue.data;
  const queued = q ? q.summary.in_queue : 0;
  const offlineWait = !!q?.waiting.some((w) => /offline|none online|no machine/i.test(w.reason));
  const screen = tab ? SCREEN[tab] : undefined;
  const items: PillNavItem[] = tabs.map((t) => ({
    id: t.id,
    label: <span data-testid={`studio-tab-${t.id}`}>{t.label}</span>,
    badge:
      t.id === 'chat' && unread.data ? (
        <span data-testid="chat-unread">{unread.data}</span>
      ) : t.id === 'queue' && offlineWait ? (
        <span className="inline-block size-1.5 rounded-full bg-g-warn align-middle" role="img" aria-label="Work waits on an offline machine" data-testid="queue-warn" />
      ) : t.id === 'queue' && queued ? (
        <span data-testid="queue-count">{queued}</span>
      ) : undefined,
  }));
  return (
    <Page data-module="studio">
      <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2" data-testid="studio-title-row" data-layout={screen ? `${screen}.tabs` : undefined} data-region="studio.tabs">
        <h1 className="m-0 text-[22px] font-semibold leading-tight text-g-ink">Studio</h1>
        {/* Narrow screens scroll the tabs sideways rather than the page. */}
        <div className="min-w-0 max-w-full overflow-x-auto">
          <PillNav items={items} activeId={tab || 'none'} label="Studio" onSelect={(id) => go(TABS.find((t) => t.id === id)?.href ?? '/studio')} />
        </div>
        <div className="ms-auto flex items-center gap-2" data-testid="studio-actions">
          {tab === 'queue' ? <MachineOnline /> : null}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More Studio" data-testid="studio-menu" />}>
              <EllipsisVertical />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {atLeast(role, 'manager') ? <DropdownMenuItem onClick={() => sheet('team')}>Team</DropdownMenuItem> : null}
              {atLeast(role, 'manager') ? <DropdownMenuItem onClick={() => sheet('tracker', { tab: 'videos' })}>Tracker</DropdownMenuItem> : null}
              {atLeast(role, 'admin') ? <DropdownMenuItem onClick={() => sheet('settings')}>Settings</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <PageBody className="gap-4">
        {/* A stable box (display: contents) so PageBody's direct children never change (W03-05). */}
        <div className="contents">{tab === 'library' || tab === 'calendar' || tab === 'footage' ? <QueueBar view={q} screen={screen} /> : null}</div>
        <Outlet />
      </PageBody>
      <StudioSheets />
    </Page>
  );
}

/** "Machine online" with a live dot at the right of the tab row on Queue (W09-19). */
function MachineOnline() {
  const workers = useQuery(workersQuery);
  if (!workers.data) return null;
  const on = workers.data.items.some((w) => w.online);
  return (
    <Badge size="sm" variant="outline" tone={on ? 'ok' : 'neutral'} live={on} data-testid="machine-online">
      {on ? 'Machine online' : 'No machine online'}
    </Badge>
  );
}

/** The queue bar (W09-02): this session's done of total, thin and full width. */
function QueueBar({ view, screen }: { view: QueueView | undefined; screen?: string }) {
  const s = view?.session;
  const pct = s && s.total ? Math.round((s.done / s.total) * 100) : 0;
  return (
    <div className="flex h-7 items-center gap-3" data-testid="queue-bar" data-layout={screen ? `${screen}.queue-bar` : undefined} data-region="studio.queue-bar">
      <span className="text-cap font-medium text-g-ink">Queue</span>
      <Progress value={pct} size="sm" className="flex-1" label={s && s.total ? `${s.done} of ${s.total} done this session` : 'Nothing queued this session'} />
    </div>
  );
}

/**
 * Cmd J (§3.1): on a chat route it focuses the composer; elsewhere in Studio
 * it points the M05 dock at the Studio agent's latest thread, then the dock
 * toggles as everywhere else.
 */
function useStudioKeys(chat: boolean, enabled: boolean) {
  const latest = useQuery({ ...threadsQuery(), enabled, select: (d) => d.items[0]?.thread_id ?? null });
  const latestId = latest.data ?? null;
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'j') return;
      if (chat) {
        const box = document.querySelector<HTMLElement>('[data-studio-composer] textarea[data-slot="ask-input"], [data-slot="agent-thread"] textarea[data-slot="ask-input"]');
        if (box) {
          e.preventDefault();
          e.stopImmediatePropagation();
          box.focus();
        }
        return;
      }
      if (latestId) setDockThread(latestId);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [chat, latestId]);
}

const WIDE = 960;

/** The sheet host: ?sheet= picks the sheet; an unknown id closes it with "That no longer exists" (§3.1). */
function StudioSheets() {
  const search = useSearch({ strict: false }) as StudioSearch;
  const sheet = useSheet();
  const { role } = useStudioRole();
  const raw = search.sheet ?? '';
  const [kind, id] = raw.includes(':') ? [raw.slice(0, raw.indexOf(':')), raw.slice(raw.indexOf(':') + 1)] : [raw, ''];
  const known = ['threads', 'shoot', 'team', 'tracker', 'settings'].includes(kind) && (!!id || kind !== 'shoot');
  const navigate = useNavigate();
  // The Library is a page now (W09-27): its old sheet links redirect to the routes.
  React.useEffect(() => {
    if (kind === 'library') void navigate({ to: '/studio/library', search: { tab: search.tab } as never, replace: true });
    else if (kind === 'style' && id) void navigate({ to: '/studio/library/styles/$id', params: { id }, search: {} as never, replace: true });
  }, [id, kind, navigate, search.tab]);
  const warned = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (raw && !known && kind !== 'library' && kind !== 'style') {
      if (warned.current !== raw) toast({ title: 'That no longer exists', tone: 'warn' });
      warned.current = raw;
      sheet(null);
    }
  }, [raw, known, kind, sheet]);
  const open = !!raw && known;
  const close = () => sheet(null);
  const wide = kind === 'team' || kind === 'tracker';
  const gate = (min: Role, what: string, node: React.ReactNode) => (role && !atLeast(role, min) ? <Forbidden what={what} /> : node);
  return (
    <Sheet open={open} onOpenChange={(o) => (!o ? close() : undefined)}>
      <SheetContent side="right" size={wide ? WIDE : 560} closeLabel="Close" className="max-w-full" data-testid={`studio-sheet-${kind}`}>
        {!open ? null : kind === 'threads' ? (
          gate('manager', 'Studio chats', <ThreadsSheet about={search.about} />)
        ) : kind === 'shoot' ? (
          <ShootSheet id={id} onGone={close} />
        ) : kind === 'team' ? (
          gate('manager', 'Team', <TeamSheet />)
        ) : kind === 'tracker' ? (
          gate('manager', 'the Tracker', <TrackerSheet tab={search.tab === 'posts' ? 'posts' : 'videos'} onTab={(t) => sheet('tracker', { tab: t })} />)
        ) : kind === 'settings' ? (
          gate('admin', 'Studio settings', <SettingsSheet />)
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
