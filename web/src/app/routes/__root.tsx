import { Outlet, createRootRouteWithContext, redirect, useLocation } from '@tanstack/react-router';
import { Toaster } from '@/components/ui/toast';
import { shouldShowWelcome } from '@/lib/onboarding';
import { onlineManager } from '@tanstack/react-query';
import { guardSession, isAuthPath, isFramelessPath, isOfflinePath, isOpenPath, noSignIn, safeRedirect } from '@/lib/session';
import { MFA_SETUP_PATH, mfaSetupNeeded } from '@/lib/mfa';
import { ReauthDialog } from '@/modules/settings/security/reauth-dialog';
import { AppFrame } from '../frame/app-frame';
import { usePhoneRoot } from '../frame/phone/use-phone';
import { useWindowEnv } from '@/modules/apps/window/environment';
import '../frame/phone/phone.css';
import type { RouterContext } from '../router';

export const Route = createRootRouteWithContext<RouterContext>()({
  // The session guard (SPEC §7.2): signed-out users go to /login and come back
  // afterwards; signed-in users skip /login and /register. /join is open to
  // both, so an invite token survives the guard. With no sign-in on a local
  // install, guardSession starts the session and /join goes Home too. Once per session the owner of
  // an unfinished workspace goes to /welcome (M12 §3.9).
  beforeLoad: async ({ context, location }) => {
    const path = location.pathname;
    // /connect (W02-19) is shown when there is no server to ask.
    if (isOfflinePath(path)) return;
    // W14-20: offline, the restored session stands in (guardSession).
    const session = await guardSession(context.queryClient);
    // No sign-in on this install: there is no invite to accept either.
    if (session && isOpenPath(path) && (await noSignIn(context.queryClient))) throw redirect({ href: '/', replace: true });
    if (isOpenPath(path)) return;
    if (!session && !isAuthPath(path)) {
      throw redirect({ to: '/login', search: { redirect: location.href }, replace: true });
    }
    if (session && isAuthPath(path)) {
      const back = safeRedirect((location.search as { redirect?: unknown }).redirect);
      throw redirect({ href: back ?? '/', replace: true });
    }
    // W01-SEC-06b (D26): an owner or admin without two-step sign-in sets it
    // up first; every workspace route would answer 403 mfa_required.
    if (session && !isFramelessPath(path) && onlineManager.isOnline() && (await mfaSetupNeeded(context.queryClient))) {
      throw redirect({ to: MFA_SETUP_PATH, search: { redirect: location.href }, replace: true });
    }
    if (session && !isFramelessPath(path) && onlineManager.isOnline() && (await shouldShowWelcome(context.queryClient, session))) {
      throw redirect({ to: '/welcome', replace: true });
    }
  },
  component: RootLayout,
});

function RootLayout() {
  // P-apps.md §6.2: inside a module window the root renders only the outlet,
  // never the frame, the sidebar or the page-wide dialogs.
  if (useWindowEnv()) return <Outlet />;
  return <PageRoot />;
}

function PageRoot() {
  const pathname = useLocation({ select: (l) => l.pathname });
  // W14-02: the phone rules (phone.css) apply on every screen under 600 px outside Electron.
  usePhoneRoot();
  return (
    <>
      {isFramelessPath(pathname) ? (
        <main id="main">
          <Outlet />
        </main>
      ) : (
        <AppFrame>
          <Outlet />
        </AppFrame>
      )}
      <Toaster />
      {/* /connect (D9) is shown when there is no server to ask, and calls no API: no session read for this dialog there. */}
      {isOfflinePath(pathname) ? null : <ReauthDialog />}
    </>
  );
}
