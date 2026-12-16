import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useRouter } from '@tanstack/react-router';
import { MessagesSquare } from 'lucide-react';
import { useWorkspaceEvents } from '@/api/events';
import { AppShell } from '@/components/app-shell';
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Kbd, KbdGroup, formatShortcut } from '@/components/ui/kbd';
import { toast } from '@/components/ui/toast';
import { useSidebar } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppearanceSync } from '@/lib/appearance-sync';
import { LocalLook, useWorkspaceLook } from '@/lib/workspace-look';
import { useChatDock } from '@/lib/chat-dock';
import { isModKey, isTypingTarget, useWindowKeydown } from '@/lib/keyboard';
import { inElectron } from '@/lib/launch';
import { isModuleOn, useModuleStates } from '@/lib/modules';
import { useNotificationStream, useUnreadCount } from '@/lib/notifications';
import { displayUser, forgetSession, signOut, useNoSignIn, useSession, useSessionExpiry, type Session } from '@/lib/session';
import { MFA_SETUP_PATH, useMfaRequired } from '@/lib/mfa';
import { useCurrentWorkspace, type CurrentWorkspace } from '@/lib/workspaces';
import { ErrorState, NotFound, RoutePending } from '../errors';
import { BrandMark } from '../shell/brand-mark';
import { activeNavItem, railDigit, type LauncherId, type NavItem } from '../nav';
import { useLaunch } from './launchers';
import { PIN, isWorkPath, railActiveId, railNav } from './rail';
import { ChatDock, ChatDockPanel } from './chat-dock';
import { FirstWorkspace } from './create-workspace';
import { FakesBadge } from './fakes-badge';
import { NotificationsInbox } from './notifications-inbox';
import { SearchDialog } from './search-dialog';
import { WorkspaceSwitcher } from './workspace-switcher';
import { PhoneFrame } from './phone/phone-frame';
import { AgentSheetHost } from '@/modules/agents/sheet';
import { AppsDrawer } from '@/modules/apps/drawer';
import { useAppPins } from '@/modules/apps/pins';
import { useWorkMode } from '@/modules/work/mode';
import { usePhone } from './phone/use-phone';
import { PwaRuntime } from '@/pwa/runtime';
import { outbox, unsentLine } from '@/pwa/outbox';
import { clearPersisted } from '@/pwa/persist';

/** Where the user menu's Profile and Settings go (M12 owns both screens). */
export const USER_MENU_HREF: Record<string, string> = { profile: '/settings', settings: '/settings' };

/**
 * The signed-in frame (SPEC §7.2): the library AppShell with the rail (C
 * §3.11, CR80: Work, Terminals, Brain, Agents, Apps and the member's pins,
 * Settings at the bottom, collapsing to icons with Cmd B), the workspace
 * switcher, the Fakes on badge, search (Cmd K), the chat dock toggle (Cmd J),
 * the notifications bell and the user menu. The 2.1 grouped sidebar is gone;
 * its modules are in P's Apps drawer (D49). On /work the chat dock is not
 * drawn: the conductor bar takes the bottom centre (2.1 CR21's rule). The
 * root route's guard only renders it for a signed-in user.
 */
export function AppFrame({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession();
  // Unmount everything signed-in the moment the session is gone.
  if (!session) return null;
  return <SignedInFrame session={session}>{children}</SignedInFrame>;
}

function WorkspaceEvents() {
  useWorkspaceEvents();
  return null;
}

function SignedInFrame({ session, children }: { session: Session; children: React.ReactNode }) {
  const queryClient = useQueryClient();
  // No sign-in on a local install: nothing to sign out of.
  const noSignIn = useNoSignIn();
  const router = useRouter();
  const location = useLocation();
  const ws = useCurrentWorkspace();
  const workspaceId = ws.workspace?.id;
  const previousWorkspace = React.useRef(workspaceId);
  React.useEffect(() => {
    if (!workspaceId) return;
    const previous = previousWorkspace.current;
    previousWorkspace.current = workspaceId;
    // An explicit space belongs to the previous workspace. Work resolves the new workspace's last space.
    if (previous && previous !== workspaceId && location.pathname.startsWith('/work/')) {
      void router.navigate({ to: '/work', replace: true });
    }
  }, [workspaceId, location.pathname, router]);
  const modules = useModuleStates();
  const pins = useAppPins();
  const [appsOpen, setAppsOpen] = React.useState(false);
  const appearance = useWorkspaceLook(session.user.id, ws.workspace?.id);
  const rail = React.useMemo(() => railNav(modules.data, pins, appearance.look.hidden), [modules.data, pins, appearance.look.hidden]);
  const page = <LocalLook.Provider value={appearance}>{children}</LocalLook.Provider>;
  const launch = useLaunch();
  const active = activeNavItem(location.pathname);
  const moduleOff = active ? !isModuleOn(modules.data, active) : false;
  const onWork = isWorkPath(location.pathname);
  const workMode = useWorkMode();
  const unread = useUnreadCount();
  const dock = useChatDock();
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [inboxOpen, setInboxOpen] = React.useState(false);
  const phone = usePhone();

  const go = React.useCallback((href: string) => void router.navigate({ href }), [router]);

  useNotificationStream();
  useAppearanceSync();
  useSessionExpiry(() => {
    forgetSession(queryClient);
    void router.navigate({ to: '/login', search: { redirect: location.href } });
  });
  // W01-SEC-06b (D26): a workspace route answered 403 mfa_required; set it up first.
  useMfaRequired(() => {
    if (location.pathname !== MFA_SETUP_PATH) void router.navigate({ to: MFA_SETUP_PATH, search: { redirect: location.pathname + location.search }, replace: true });
  });

  const openRail = React.useCallback(
    (id: string, href?: string) => {
      if (id === 'apps') {
        setAppsOpen((o) => !o);
        return;
      }
      const pin = id.startsWith(PIN) ? pins.pins.find((p) => `${PIN}${p.id}` === id) : undefined;
      if (pin?.launch) {
        void launch(pin.launch as LauncherId);
        return;
      }
      const to = href ?? USER_MENU_HREF[id];
      if (to) go(to);
    },
    [pins.pins, launch, go],
  );

  useWindowKeydown((e) => {
    if (isModKey(e, 'j')) {
      // The conductor bar owns the bottom centre on /work; there is no dock to open there.
      if (onWork) return;
      e.preventDefault();
      dock.toggle();
      return;
    }
    // C §3.6: Cmd 1 to Cmd 6 in the app, Alt 1 to Alt 6 in a browser tab (Alt digit types a character in a field).
    const desktop = inElectron();
    const n = railDigit(e, desktop);
    if (!n || (!desktop && isTypingTarget(e.target))) return;
    const item = rail.keys[n - 1];
    if (!item) return;
    e.preventDefault();
    if (item.href || item.id === 'apps') openRail(item.id, item.href);
  });

  // W14-01: below 600 CSS px, outside Electron, the phone shell replaces the sidebar shell.
  if (phone) {
    return (
      <>
        <PhoneFrame session={session} ws={ws} moduleOff={moduleOff} notFound={<NotFound />}>
          {page}
        </PhoneFrame>
        {ws.workspace ? <WorkspaceEvents key={ws.workspace.id} /> : null}
        {/* The agent sheet opens over any page from ?agent= (M05 §3.5); on a phone there is no dock to carry it. */}
        {ws.workspace ? <AgentSheetHost key={`agent-sheet-${ws.workspace.id}`} /> : null}
        <PwaRuntime userId={session.user.id} />
      </>
    );
  }

  return (
    <>
      <AppShell
        brand={{ name: 'FounderOS', mark: <BrandMark size={20} /> }}
        nav={rail.nav}
        footerNav={rail.footer}
        activeId={moduleOff ? '' : railActiveId(location.pathname, pins, appsOpen)}
        onNavigate={openRail}
        // Simple mode on Work has no rail (C §3.11, C-61).
        className={onWork && workMode === 'simple' ? '[&>[data-slot=sidebar]]:hidden' : undefined}
        user={displayUser(session.user)}
        onSignOut={noSignIn ? undefined : async () => {
          try {
            // W14-21: unsent ideas are warned about first; W14-20: the phone's cache goes with the session.
            const unsent = await outbox().countForUser(session.user.id);
            if (unsent > 0 && !window.confirm(`${unsentLine(unsent)} Signing out deletes them from this device.`)) return;
            await outbox().clearUser(session.user.id);
            await clearPersisted();
            await signOut(queryClient);
            await router.navigate({ to: '/login' });
          } catch (err) {
            toast.error('Sign out failed', { description: err instanceof Error ? err.message : String(err) });
          }
        }}
        // Cmd K is the palette's (R8), so the field's own Cmd K focus is off; typing in it opens the palette.
        search={{ value: '', onValueChange: () => setSearchOpen(true), placeholder: 'Search', shortcut: false }}
        notifications={{ count: unread ?? 0, onOpen: () => setInboxOpen(true) }}
        topbarStart={<TopbarStart ws={ws} active={moduleOff ? null : active} dock={onWork ? null : { open: dock.open, toggle: dock.toggle }} />}
      >
        <RailVars hidden={onWork && workMode === 'simple'} />
        <FrameContent ws={ws} moduleOff={moduleOff} dock={!onWork}>
          {page}
        </FrameContent>
        {ws.workspace ? <AppsDrawer key={`apps-${ws.workspace.id}`} open={appsOpen} onOpenChange={setAppsOpen} /> : null}
      </AppShell>
      {ws.workspace ? <WorkspaceEvents key={ws.workspace.id} /> : null}
      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
      {/* On /work the conductor bar takes the bottom centre, so only the agent sheet (?agent=) stays. */}
      {ws.workspace ? onWork ? <AgentSheetHost key={`agent-sheet-${ws.workspace.id}`} /> : <ChatDock key={`dock-${ws.workspace.id}`} /> : null}
      <NotificationsInbox open={inboxOpen} onOpenChange={setInboxOpen} />
      <PwaRuntime userId={session.user.id} />
    </>
  );
}

/** What fills the page: the route once a workspace is confirmed, else the workspace's own states. */
function FrameContent({ ws, moduleOff, dock, children }: { ws: CurrentWorkspace; moduleOff: boolean; dock: boolean; children: React.ReactNode }) {
  if (ws.isPending) return <RoutePending />;
  if (ws.error) return <ErrorState error={ws.error} onRetry={ws.refetch} />;
  if (!ws.workspaces.length) return <FirstWorkspace />;
  if (!ws.workspace) return <RoutePending />;
  if (moduleOff) return <NotFound />;
  // The expanded chat dock is a flex sibling of the page: it narrows the page
  // instead of covering it (SPEC §7.5). The collapsed bar is fixed over the
  // page, so every page's foot keeps the room it covers (W03-29, app/shell/dock-reserve.ts).
  return (
    <div className="flex min-w-0 items-start">
      <div className="min-w-0 flex-1 pb-[var(--fos-dock-reserve,0px)]" data-slot="frame-page">
        {children}
      </div>
      {dock ? <ChatDockPanel key={`dock-panel-${ws.workspace.id}`} /> : null}
    </div>
  );
}

function TopbarStart({ ws, active, dock }: { ws: CurrentWorkspace; active: NavItem | null; dock: { open: boolean; toggle: () => void } | null }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {/* W02-14: one line inside the 56 px bar. Every crumb may shrink and truncate; the workspace crumb hides below 900 CSS px. */}
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className="min-w-0 max-[900px]:hidden" data-testid="breadcrumb-workspace">
            <WorkspaceSwitcher current={ws.workspace} workspaces={ws.workspaces} />
          </BreadcrumbItem>
          {active ? (
            <>
              <BreadcrumbSeparator className="max-[900px]:hidden" />
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage className="truncate" data-testid="topbar-page">
                  {active.label}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </>
          ) : null}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ms-auto flex flex-none items-center gap-1">
        <FakesBadge workspaceId={ws.workspace?.id ?? null} />
        {dock ? (
        <Tooltip>
          <TooltipTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Chat dock" aria-pressed={dock.open} onClick={dock.toggle} data-testid="chat-dock-toggle" />}>
            <MessagesSquare />
          </TooltipTrigger>
          <TooltipContent side="bottom">
            Chat dock{' '}
            <KbdGroup>
              {formatShortcut('mod+j').map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </KbdGroup>
          </TooltipContent>
        </Tooltip>
        ) : null}
      </div>
    </div>
  );
}

/**
 * P's Apps drawer opens at the rail's right edge under the top bar
 * (`--rail-width`, `--topbar-height`, read by drawer.tsx until the kit Sheet
 * takes an inset, L-P-1). The rail is the kit sidebar, so its edge is
 * measured, through collapse and the phone sheet.
 */
function RailVars({ hidden }: { hidden: boolean }) {
  const { state, isMobile } = useSidebar();
  React.useLayoutEffect(() => {
    const root = document.documentElement;
    const set = () => {
      const nav = document.querySelector<HTMLElement>('[data-slot="sidebar"]:not([data-mobile]) > nav');
      const bar = document.querySelector<HTMLElement>('[data-slot="app-topbar"]');
      const w = hidden || isMobile || !nav ? 0 : Math.round(nav.getBoundingClientRect().right);
      root.style.setProperty('--rail-width', `${Math.max(0, w)}px`);
      root.style.setProperty('--topbar-height', `${bar ? bar.offsetHeight : 0}px`);
    };
    set();
    const nav = document.querySelector<HTMLElement>('[data-slot="sidebar"]:not([data-mobile]) > nav');
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(set);
    if (nav) ro?.observe(nav);
    return () => {
      ro?.disconnect();
      root.style.removeProperty('--rail-width');
      root.style.removeProperty('--topbar-height');
    };
  }, [state, isMobile, hidden]);
  return null;
}
