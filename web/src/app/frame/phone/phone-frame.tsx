import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useRouter } from '@tanstack/react-router';
import { Bell, ChevronLeft, ClipboardCheck, House, Menu, MessagesSquare, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DockTabBar } from '@/components/ui/dock';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { toast } from '@/components/ui/toast';
import { approvalsQuery, pendingCount } from '@/modules/approvals/api';
import { useNotificationStream, useUnreadCount } from '@/lib/notifications';
import { signOut, useNoSignIn, type Session } from '@/lib/session';
import { switchWorkspace, type CurrentWorkspace } from '@/lib/workspaces';
import { outbox, unsentLine } from '@/pwa/outbox';
import { clearPersisted } from '@/pwa/persist';
import { setViewOnly, VIEW_ONLY_MESSAGE } from '@/pwa/write-guard';
import { ErrorState, RoutePending } from '../../errors';
import { BrandMark } from '../../shell/brand-mark';
import { FirstWorkspace } from '../create-workspace';
import { FakesBadge } from '../fakes-badge';
import { CaptureForm } from './capture-form';
import { MORE_FIRST, detailOf, isViewOnlyPath, moreViewOnly, phoneTitle } from './routes';

/**
 * The phone shell (W14-01; spec/v2/workstreams/W14-mobile.md §4.2): below
 * 600 CSS px and never in Electron. A top bar with the page title (and a
 * back chevron on detail screens) and the bell; a bottom bar with Home,
 * Approvals, Capture (the raised centre action), Chats and More: the kit
 * DockTabBar (L-W14-1), above the safe area. Detail screens
 * hide the bottom bar. View-only routes say so in one line, don't draw
 * `data-fos-write` controls (phone.css), and the write guard refuses writes.
 */

const BAR_ID = 'phone-bar';

export function PhoneFrame({ session, ws, moduleOff, notFound, children }: { session: Session; ws: CurrentWorkspace; moduleOff: boolean; notFound: React.ReactNode; children: React.ReactNode }) {
  const location = useLocation();
  const router = useRouter();
  const search = location.search as Record<string, unknown>;
  const detail = detailOf(location.pathname, search);
  const viewOnly = isViewOnlyPath(location.pathname);
  const [more, setMore] = React.useState(false);
  const [capture, setCapture] = React.useState(false);
  const unread = useUnreadCount();
  const approvals = useQuery({ ...approvalsQuery, enabled: !!ws.workspace });
  const pending = pendingCount(approvals.data);

  useNotificationStream();

  // The view-only attribute drives phone.css (the root sets data-fos-phone); the guard follows the route.
  React.useLayoutEffect(() => {
    const h = document.documentElement;
    if (viewOnly) h.setAttribute('data-fos-view-only', '');
    else h.removeAttribute('data-fos-view-only');
    setViewOnly(viewOnly);
    return () => {
      h.removeAttribute('data-fos-view-only');
      setViewOnly(false);
    };
  }, [viewOnly]);

  const title = phoneTitle(location.pathname);
  const go = (href: string) => void router.navigate({ href });

  let content: React.ReactNode;
  if (ws.isPending) content = <RoutePending />;
  else if (ws.error) content = <ErrorState error={ws.error} onRetry={ws.refetch} />;
  else if (!ws.workspaces.length) content = <FirstWorkspace />;
  else if (!ws.workspace) content = <RoutePending />;
  else if (moduleOff) content = notFound;
  else content = children;

  return (
    <div data-slot="phone-frame" className="flex min-h-dvh flex-col" data-detail={detail ? '' : undefined}>
      <header data-slot="phone-topbar" aria-label="Top bar" data-glass="chrome" className="glass-chrome sticky top-0 z-20 pt-[env(safe-area-inset-top)] shadow-[var(--gl-chrome-edge),0_1px_0_var(--gl-groove)]">
        <div className="flex h-14 items-center gap-1 ps-[max(8px,env(safe-area-inset-left))] pe-[max(8px,env(safe-area-inset-right))]">
          {detail ? (
            <Button variant="ghost" size="icon-lg" className="size-11" aria-label="Back" data-testid="phone-back" onClick={() => (window.history.length > 1 ? router.history.back() : go(detail.back))}>
              <ChevronLeft className="size-6" />
            </Button>
          ) : (
            <span className="flex size-11 items-center justify-center">
              <BrandMark size={20} />
            </span>
          )}
          <h1 className="m-0 min-w-0 flex-1 truncate text-card-title font-medium text-g-ink" data-testid="phone-title">
            {title}
          </h1>
          <FakesBadge workspaceId={ws.workspace?.id ?? null} />
          <Button
            variant="ghost"
            size="icon-lg"
            className="relative size-11"
            aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
            data-testid="phone-bell"
            render={<Link to="/notifications" />}
          >
            <Bell className="size-5" />
            {unread ? (
              <Badge size="sm" tone="accent" className="pointer-events-none absolute -end-0.5 -top-0.5 min-w-5 justify-center px-1" data-testid="phone-bell-count">
                {unread > 99 ? '99+' : unread}
              </Badge>
            ) : null}
          </Button>
        </div>
      </header>
      <main id="main" className={detail ? 'flex-1 pb-[env(safe-area-inset-bottom)]' : 'flex-1 pb-[calc(env(safe-area-inset-bottom)+96px)]'}>
        {viewOnly ? (
          <p className="m-0 px-4 pt-3 text-cap text-g-muted" data-testid="view-only-line">
            {VIEW_ONLY_MESSAGE}
          </p>
        ) : null}
        {content}
      </main>
      {detail ? null : (
        <DockTabBar
          id={BAR_ID}
          data-testid="phone-bar"
          label="Main"
          items={[
            { id: 'home', label: 'Home', icon: House, href: '/' },
            { id: 'approvals', label: 'Approvals', icon: ClipboardCheck, href: '/approvals', badge: pending },
            { id: 'capture', label: 'Capture', icon: Plus, primary: true },
            { id: 'chats', label: 'Chats', icon: MessagesSquare, href: '/chat' },
            { id: 'more', label: 'More', icon: Menu },
          ]}
          activeId={barActive(location.pathname)}
          onSelect={(id, href) => {
            if (href) go(href);
            else if (id === 'capture') setCapture(true);
            else if (id === 'more') setMore(true);
          }}
        />
      )}
      <MoreSheet open={more} onOpenChange={setMore} session={session} ws={ws} onGo={(href) => (setMore(false), go(href))} />
      <Drawer open={capture} onOpenChange={setCapture}>
        <DrawerContent data-testid="capture-sheet">
          <DrawerHeader>
            <DrawerTitle>New idea</DrawerTitle>
          </DrawerHeader>
          <div className="px-4 pb-6">{capture ? <CaptureForm userId={session.user.id} onDone={() => setCapture(false)} /> : null}</div>
        </DrawerContent>
      </Drawer>
    </div>
  );
}

/** The bar item a path belongs to: Home, Approvals or Chats; other screens (reached from More) light none. */
function barActive(pathname: string): string | undefined {
  if (pathname === '/') return 'home';
  if (pathname.startsWith('/approvals')) return 'approvals';
  if (pathname.startsWith('/chat')) return 'chats';
  return undefined;
}

function MoreSheet({ open, onOpenChange, session, ws, onGo }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session; ws: CurrentWorkspace; onGo: (href: string) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [confirm, setConfirm] = React.useState<number | null>(null);
  const noSignIn = useNoSignIn();

  const doSignOut = async () => {
    try {
      await outbox().clearUser(session.user.id);
      await clearPersisted();
      await signOut(qc);
      await router.navigate({ to: '/login' });
    } catch (err) {
      toast.error('Sign out failed', { description: err instanceof Error ? err.message : String(err) });
    }
  };
  const askSignOut = async () => {
    const n = await outbox().countForUser(session.user.id);
    if (n > 0) setConfirm(n);
    else await doSignOut();
  };

  return (
    <Drawer open={open} onOpenChange={(o) => (onOpenChange(o), o ? null : setConfirm(null))}>
      <DrawerContent data-testid="more-sheet">
        <DrawerHeader>
          <DrawerTitle>More</DrawerTitle>
        </DrawerHeader>
        <div className="flex flex-col gap-4 px-4 pb-6">
          <ul className="m-0 flex list-none flex-col p-0" aria-label="Phone screens" data-testid="more-first">
            {MORE_FIRST.map((l) => (
              <li key={l.id}>
                <Button variant="ghost" className="min-h-12 w-full justify-start text-body" onClick={() => onGo(l.href)} data-testid={`more-${l.id}`}>
                  {l.label}
                </Button>
              </li>
            ))}
          </ul>
          <section aria-labelledby="more-view-only">
            <h2 id="more-view-only" className="m-0 px-3 pb-1 text-cap font-medium text-g-muted">
              View only
            </h2>
            <ul className="m-0 flex list-none flex-col p-0" data-testid="more-view-only">
              {moreViewOnly().map((i) => (
                <li key={i.id}>
                  <Button variant="ghost" className="min-h-12 w-full justify-start text-body" onClick={() => onGo(i.href)} data-testid={`more-${i.id}`}>
                    <i.icon className="size-4 text-g-muted" />
                    {i.label}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
          {ws.workspaces.length > 1 ? (
            <section aria-labelledby="more-workspaces">
              <h2 id="more-workspaces" className="m-0 px-3 pb-1 text-cap font-medium text-g-muted">
                Workspace
              </h2>
              <ul className="m-0 flex list-none flex-col p-0" data-testid="more-workspaces">
                {ws.workspaces.map((w) => (
                  <li key={w.id}>
                    <Button
                      variant="ghost"
                      className="min-h-12 w-full justify-start text-body"
                      aria-pressed={w.id === ws.workspace?.id}
                      onClick={() => {
                        onOpenChange(false);
                        switchWorkspace(qc, w.id).catch((err: unknown) => toast.error('Switching workspace failed', { description: err instanceof Error ? err.message : String(err) }));
                      }}
                    >
                      {w.name}
                      {w.id === ws.workspace?.id ? <span className="ms-auto text-cap text-g-muted">Current</span> : null}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {noSignIn ? null : confirm ? (
            <div role="alert" className="flex flex-col gap-3 rounded-card bg-g-card-2 p-4" data-testid="signout-warning">
              <p className="m-0 text-body text-g-ink">{unsentLine(confirm)} Signing out deletes them from this phone.</p>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" className="min-h-12" onClick={() => setConfirm(null)}>
                  Keep them
                </Button>
                <Button variant="destructive" className="min-h-12" onClick={() => void doSignOut()}>
                  Sign out
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" className="min-h-12 w-full" onClick={() => void askSignOut()} data-testid="more-signout">
              Sign out {session.user.name ? `(${session.user.name})` : ''}
            </Button>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
