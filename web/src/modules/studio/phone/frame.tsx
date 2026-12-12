import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Page } from '@/components/ui/page';
import { PillNav } from '@/components/ui/pill-nav';
import { Skeleton } from '@/components/ui/skeleton';
import { useOnline } from '@/pwa/runtime';
import { queueQuery } from '../api';
import { TABS, activeTab } from '../frame';
import { StudioLanding } from '../landing';
import { atLeast, useStudioRole } from '../states';
import './watch.css';

/**
 * Studio on a phone (W14-11, W14-12, W14-14; W14 §4.3). The Studio frame's
 * title row gives way to the phone's top bar: a pill row of the tabs on list
 * screens, nothing over Watch or a thread (detail screens). /studio leads
 * with To review (W09-62's review[] from GET /queue), then the Studio chat.
 * Library, Footage and Queue are view-only on a phone.
 */
/** The parity screen a tab is measured as (W16 records), as the desktop frame names it. */
const SCREEN_OF: Record<string, string | undefined> = { chat: 'studio-chat', library: 'studio-library', queue: 'studio-queue' };

export function PhoneStudioFrame() {
  const path = useLocation({ select: (l) => l.pathname });
  const navigate = useNavigate();
  const { role } = useStudioRole();
  const tab = activeTab(path);
  // Watch is full screen under the top bar; a Studio chat thread keeps the tab row above it, as GladOS did at 390 (W16's studio-chat record).
  const detail = path.startsWith('/studio/videos/');
  if (detail) {
    return (
      <Page data-module="studio" data-testid="phone-studio" className="gap-3 pt-2">
        <Outlet />
      </Page>
    );
  }
  const tabs = TABS.filter((t) => !role || atLeast(role, t.min) || t.id === tab);
  const screen = SCREEN_OF[tab || ''];
  return (
    <Page data-module="studio" data-testid="phone-studio" className="gap-3">
      {/* The same layout tag as the desktop frame's tab row, so W16's 390 order check finds it (CR7). */}
      <div className="min-w-0" data-layout={screen ? `${screen}.tabs` : undefined} data-region="studio.tabs">
        <PillNav items={tabs.map((t) => ({ id: t.id, label: t.label }))} activeId={tab || 'none'} label="Studio" onSelect={(id) => void navigate({ to: TABS.find((t) => t.id === id)?.href ?? '/studio' })} />
      </div>
      <Outlet />
    </Page>
  );
}

function stamp(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** /studio on a phone: To review first, then the chat. */
export function PhoneStudio() {
  return (
    <div className="flex flex-col gap-4" data-testid="phone-studio-landing">
      <ToReview />
      <section aria-label="Studio chat" data-testid="phone-studio-chat" className="flex flex-col gap-2">
        <h2 className="m-0 text-cap font-medium text-g-muted">Studio chat</h2>
        <StudioLanding />
      </section>
    </div>
  );
}

export function ToReview() {
  const q = useQuery({ ...queueQuery, refetchInterval: 30_000 });
  const online = useOnline();
  const rows = q.data?.review ?? [];
  return (
    <Card data-testid="to-review">
      <CardHeader className="pb-0">
        <CardTitle className="flex items-center gap-2">
          To review <span className="text-cap font-normal text-g-muted">{q.data ? rows.length : '—'}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1 py-2">
        {!online && q.data ? <p className="m-0 text-cap text-g-muted">Last updated {stamp(q.dataUpdatedAt)}</p> : null}
        {q.isPending ? (
          <Skeleton className="h-14 w-full" />
        ) : q.error && !q.data ? (
          <p className="m-0 text-body text-g-err">{q.error.message}</p>
        ) : rows.length ? (
          <ul className="m-0 flex list-none flex-col p-0" data-testid="to-review-list">
            {rows.map((r) => (
              <li key={`${r.edit_id}:${r.version}`}>
                <Link
                  to="/studio/videos/$id"
                  params={{ id: r.edit_id }}
                  search={{ v: r.version }}
                  className="flex min-h-14 items-center gap-3 rounded-input py-1.5 outline-none focus-visible:glass-focus"
                  data-testid="to-review-row"
                >
                  {r.poster_url ? <img src={r.poster_url} alt="" className="h-12 w-[72px] flex-none rounded-[8px] object-cover" /> : <span className="h-12 w-[72px] flex-none rounded-[8px] bg-g-card-2" aria-hidden />}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body text-g-ink">{r.name}</span>
                    <span className="text-cap text-g-muted">v{r.version}</span>
                  </span>
                  {r.unseen ? (
                    <Badge size="xs" tone="accent">
                      New
                    </Badge>
                  ) : null}
                  <ChevronRight className="size-4 flex-none text-g-muted" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 py-3 text-body text-g-muted" data-testid="to-review-empty">
            Nothing is waiting for review.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
