import { useEffect, useRef } from 'react';
import { onlineManager, queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { clearCsrfToken } from '@/api/csrf';
import type { paths } from '@/api/schema';
import { z } from 'zod';
import { ApiError, apiError, isUnauthorized, reach } from './api-error';
import { clearWelcomeCheck } from './welcome-check';
import { clearPersisted } from '@/pwa/persist';

/**
 * The upstream session (SPEC §7.2): `/api/v1/auth/session`, `sign-in/email`,
 * `sign-up/email` and `sign-out`. The session rides on the httpOnly cookie the
 * server sets; the app only ever holds the user it reports.
 */
type SessionBody = paths['/api/v1/auth/session']['get']['responses'][200]['content']['application/json'];
export type SessionUser = NonNullable<SessionBody['user']>;
export type Session = { user: SessionUser; session: NonNullable<SessionBody['session']> };

export const SESSION_KEY = ['session'] as const;

const norm = (pathname: string) => pathname.replace(/\/+$/, '') || '/';
const under = (p: string, root: string) => p === root || p.startsWith(`${root}/`);

/** Sign-in screens: signed-out users only; a signed-in user is sent on. */
export const AUTH_PATHS: readonly string[] = ['/login', '/register'];
/** Open to everyone, signed in or not: the invite accept page (`/join`, `/join/:token`). */
export const OPEN_PATHS: readonly string[] = ['/join'];
/**
 * Rendered with no server at all: the desktop app's "can't reach your server"
 * page (W02-19). The guard asks for no session there.
 */
export const OFFLINE_PATHS: readonly string[] = ['/connect'];
/** Rendered without the app shell (no sidebar or top bar), with or without a workspace. */
export const FRAMELESS_PATHS: readonly string[] = [...AUTH_PATHS, ...OPEN_PATHS, ...OFFLINE_PATHS, '/welcome', '/mfa'];

export function isAuthPath(pathname: string): boolean {
  return AUTH_PATHS.includes(norm(pathname));
}

export function isOpenPath(pathname: string): boolean {
  const p = norm(pathname);
  return OPEN_PATHS.some((root) => under(p, root));
}

export function isOfflinePath(pathname: string): boolean {
  const p = norm(pathname);
  return OFFLINE_PATHS.some((root) => under(p, root));
}

/** A signed-out user may open it. Everything else sends them to /login. */
export function isPublicPath(pathname: string): boolean {
  return isAuthPath(pathname) || isOpenPath(pathname);
}

export function isFramelessPath(pathname: string): boolean {
  const p = norm(pathname);
  return FRAMELESS_PATHS.some((root) => under(p, root));
}

/** `/login` and `/register` search params: where to go once signed in. */
export const authSearch = z.object({
  redirect: z.string().optional().catch(undefined),
  /** W01-SEC-06b: a sign-in that still needs its code (Google and the desktop app land here with one). */
  challenge: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional()
    .catch(undefined),
});

/** Only same-app paths are followed after sign-in (no open redirect, no loop back to sign-in). */
export function safeRedirect(target: unknown): string | null {
  if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) return null;
  if (isAuthPath(target.split(/[?#]/)[0] ?? '')) return null;
  return target;
}

export async function fetchSession(): Promise<Session | null> {
  const { data, error, response } = await reach(() => api.GET('/api/v1/auth/session'));
  if (response.status === 401) return null;
  if (!response.ok || !data) throw apiError(response.status, error, `The session check failed (HTTP ${response.status}).`);
  return data.user && data.session ? { user: data.user, session: data.session } : null;
}

export const sessionQuery = queryOptions({
  queryKey: SESSION_KEY,
  queryFn: fetchSession,
  staleTime: 60_000,
  retry: false,
});

/**
 * `/api/v1/auth/config`: whether this machine must sign in. A local install
 * has no sign-in (FOS_SIGN_IN unset): the server signs this machine in as the
 * install's owner (POST /api/v1/auth/local). A server without the config, or
 * one that can't be read, signs in as before.
 */
export const authConfigQuery = queryOptions({
  queryKey: ['auth-config'] as const,
  queryFn: async () => {
    const { data, response } = await reach(() => api.GET('/api/v1/auth/config'));
    return { signIn: !(response.ok && data?.sign_in === false) };
  },
  staleTime: Infinity,
  retry: false,
});

/** Whether this install has no sign-in for this machine. */
export async function noSignIn(queryClient: QueryClient): Promise<boolean> {
  try {
    return !(await queryClient.fetchQuery(authConfigQuery)).signIn;
  } catch {
    return false;
  }
}

/** For components: no sign-in, so nothing to sign out of. */
export function useNoSignIn(): boolean {
  return useQuery(authConfigQuery).data?.signIn === false;
}

/**
 * The session for the root guard. Offline (W14-20), a restored session is
 * used as it is: the check can't run, and a paused query would hold the
 * first screen forever. Online, it is checked as usual, and on an install
 * without sign-in a missing one is started here, so no sign-in screen shows.
 */
export async function guardSession(queryClient: QueryClient): Promise<Session | null> {
  if (!onlineManager.isOnline()) return queryClient.getQueryData<Session | null>(SESSION_KEY) ?? null;
  const session = await queryClient.fetchQuery(sessionQuery);
  if (session || !(await noSignIn(queryClient))) return session;
  // A refusal (the server changed its mind) leaves the sign-in screen as before.
  const { response } = await reach(() => api.POST('/api/v1/auth/local'));
  return response.ok ? refreshSession(queryClient) : null;
}

export function useSession() {
  return useQuery(sessionQuery);
}

const AUTH_FALLBACK: Record<number, string> = {
  401: "That email and password don't match an account.",
  403: "This FounderOS install takes new accounts by invite only. Ask its owner for an invite link.",
  409: 'An account with that email already exists.',
  429: 'Too many attempts. Wait a minute, then try again.',
};

function authError(status: number, body: unknown, what: string): ApiError {
  return apiError(status, body, AUTH_FALLBACK[status] ?? `${what} failed (HTTP ${status}).`);
}

/** A sign-in whose password passed but which needs its two-step code (W01-SEC-06b). */
export type MfaChallenge = { challenge: string };

/**
 * Sign in. For an account with two-step sign-in the server answers a
 * challenge instead of a session; complete it with verifyMfa.
 */
export async function signIn(queryClient: QueryClient, credentials: { email: string; password: string }): Promise<Session | MfaChallenge> {
  const { data, error, response } = await reach(() => api.POST('/api/v1/auth/sign-in/email', { body: credentials }));
  if (!response.ok) throw authError(response.status, error, 'Sign in');
  const body = data as { mfa_required?: boolean; challenge?: string } | undefined;
  if (body?.mfa_required && body.challenge) return { challenge: body.challenge };
  return refreshSession(queryClient);
}

/**
 * The second step: a 6-digit code from the authenticator app, or a recovery
 * code. A wrong code throws invalid_code (try again); a dead challenge throws
 * challenge_expired (sign in again).
 */
export async function verifyMfa(queryClient: QueryClient, challenge: string, code: string): Promise<Session> {
  const { error, response } = await reach(() => api.POST('/api/v1/fos/auth/mfa/verify', { body: { challenge, code } }));
  if (!response.ok) throw apiError(response.status, error, response.status === 429 ? AUTH_FALLBACK[429]! : `Checking the code failed (HTTP ${response.status}).`);
  return refreshSession(queryClient);
}

/**
 * Sign up. After an install's first account, the server takes new accounts by
 * invite only (FOS_SIGNUP, W01-SEC-02b): `invite` is the invite link's token,
 * which sign-up checks and POST /fos/invites/redeem then consumes.
 */
export async function signUp(queryClient: QueryClient, account: { name: string; email: string; password: string; invite?: string }): Promise<Session> {
  const { error, response } = await reach(() => api.POST('/api/v1/auth/sign-up/email', { body: account }));
  if (!response.ok) throw authError(response.status, error, 'Creating the account');
  return refreshSession(queryClient);
}

/** Re-read the session after the server set its cookie. */
async function refreshSession(queryClient: QueryClient): Promise<Session> {
  const session = await fetchSession();
  if (!session) throw new ApiError('The server accepted the sign in but reported no session. Check that cookies are allowed.', 0, 'no_session');
  queryClient.setQueryData(SESSION_KEY, session);
  return session;
}

/** Sign out, then drop everything cached for the old session. */
export async function signOut(queryClient: QueryClient): Promise<void> {
  const { error, response } = await reach(() => api.POST('/api/v1/auth/sign-out'));
  if (!response.ok && response.status !== 401) throw apiError(response.status, error, `Sign out failed (HTTP ${response.status}).`);
  forgetSession(queryClient);
}

/**
 * The session is gone (signed out, or a call answered 401): record the null
 * session first, so the signed-in frame unmounts, then drop everything cached.
 */
export function forgetSession(queryClient: QueryClient): void {
  clearCsrfToken();
  clearWelcomeCheck();
  // W14-20: the phone's persisted reads go with the session.
  void clearPersisted();
  queryClient.setQueryData(SESSION_KEY, null);
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] });
}

/** Call `onExpired` when any query fails with 401: the session ended on the server. */
export function useSessionExpiry(onExpired: () => void): void {
  const queryClient = useQueryClient();
  const ref = useRef(onExpired);
  useEffect(() => {
    ref.current = onExpired;
  });
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'error') return;
        if (event.query.queryKey[0] === SESSION_KEY[0] || !isUnauthorized(event.action.error)) return;
        ref.current();
      }),
    [queryClient],
  );
}

/** The name the shell shows: the user's name, else their email. Initials from the same. */
export function displayUser(user: SessionUser): { name: string; email?: string; initials: string } {
  const name = user.name?.trim() || user.email;
  const words = name.includes('@') ? [name] : name.split(/\s+/).filter(Boolean);
  const initials = (words.length > 1 ? `${words[0]![0]}${words[words.length - 1]![0]}` : (words[0]?.[0] ?? '?')).toUpperCase();
  return { name, email: user.name?.trim() ? user.email : undefined, initials };
}
