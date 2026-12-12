import { useEffect, useRef } from 'react';
import { queryOptions, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { ApiError, apiError, reach } from './api-error';

/**
 * Two-step sign-in and fresh sign-in (W01-SEC-06b, 06e; platform.yaml):
 * the caller's MFA state, enrolment, recovery codes and re-auth. These are
 * account routes: a session, no workspace, so an owner or admin that the
 * server sends here with 403 mfa_required can still set it up.
 */
export type MfaStatus = components['schemas']['MFAStatus'];
export type TotpSetup = { otpauth_uri: string; secret: string; issuer: string; account: string; digits: number; period: number };

export const MFA_KEY = ['account', 'mfa'] as const;
/** Where the server sends an owner or admin without a factor (error.setup). */
export const MFA_SETUP_PATH = '/mfa';

export async function fetchMfaStatus(): Promise<MfaStatus> {
  const { data, error, response } = await reach(() => api.GET('/api/v1/fos/account/mfa'));
  if (!response.ok || !data) throw apiError(response.status, error, `Reading two-step sign-in failed (HTTP ${response.status}).`);
  return data;
}

export const mfaStatusQuery = queryOptions({ queryKey: MFA_KEY, queryFn: fetchMfaStatus, staleTime: 60_000, retry: false });

/** Whether this account must set up two-step sign-in before it can go on. */
export async function mfaSetupNeeded(queryClient: QueryClient): Promise<boolean> {
  try {
    const s = await queryClient.fetchQuery(mfaStatusQuery);
    return s.required && !s.enrolled;
  } catch {
    // The route itself will answer mfa_required if it applies; never block on a failed check.
    return false;
  }
}

/** A workspace route refused because this owner or admin hasn't set up two-step sign-in (403 mfa_required). */
export function isMfaRequired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'mfa_required';
}

/**
 * Call `onRequired` when any query fails with 403 mfa_required: the person
 * became an owner or admin (a new workspace, a promotion, the default
 * workspace sign-up makes) or turned two-step sign-in off. The frame sends
 * them to /mfa.
 */
export function useMfaRequired(onRequired: () => void): void {
  const queryClient = useQueryClient();
  const ref = useRef(onRequired);
  useEffect(() => {
    ref.current = onRequired;
  });
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'error' || !isMfaRequired(event.action.error)) return;
        void queryClient.invalidateQueries({ queryKey: MFA_KEY });
        ref.current();
      }),
    [queryClient],
  );
}

export async function beginTotp(): Promise<TotpSetup> {
  const { data, error, response } = await reach(() => api.POST('/api/v1/fos/account/mfa/totp'));
  if (!response.ok || !data) throw apiError(response.status, error, `Starting two-step sign-in failed (HTTP ${response.status}).`);
  return data as TotpSetup;
}

export async function confirmTotp(queryClient: QueryClient, code: string): Promise<string[]> {
  const { data, error, response } = await reach(() => api.POST('/api/v1/fos/account/mfa/totp/confirm', { body: { code } }));
  if (!response.ok || !data) throw apiError(response.status, error, `That code didn't work (HTTP ${response.status}).`);
  await queryClient.invalidateQueries({ queryKey: MFA_KEY });
  return data.recovery_codes;
}

export async function newRecoveryCodes(queryClient: QueryClient): Promise<string[]> {
  const { data, error, response } = await reach(() => api.POST('/api/v1/fos/account/mfa/recovery-codes'));
  if (!response.ok || !data) throw apiError(response.status, error, `Making new recovery codes failed (HTTP ${response.status}).`);
  await queryClient.invalidateQueries({ queryKey: MFA_KEY });
  return data.recovery_codes;
}

export async function removeTotp(queryClient: QueryClient): Promise<void> {
  const { error, response } = await reach(() => api.DELETE('/api/v1/fos/account/mfa/totp'));
  if (!response.ok) throw apiError(response.status, error, `Turning two-step sign-in off failed (HTTP ${response.status}).`);
  await queryClient.invalidateQueries({ queryKey: MFA_KEY });
}

/** Confirm it's you for the next 10 minutes (FreshAuth routes). */
export async function reauth(body: { password?: string; code?: string }): Promise<void> {
  const { error, response } = await reach(() => api.POST('/api/v1/fos/account/reauth', { body }));
  if (!response.ok) throw apiError(response.status, error, `That didn't work (HTTP ${response.status}).`);
}

/** The setup key in groups of four, as authenticator apps print it. */
export function groupKey(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

/** The recovery codes as a text file to keep. */
export function recoveryCodesFile(codes: string[], account: string): string {
  return [
    `FounderOS recovery codes for ${account}`,
    'Each code signs you in once if you lose your authenticator app. Keep them somewhere safe.',
    '',
    ...codes,
    '',
  ].join('\n');
}

// The re-auth handler lives with the API client, which retries through it.
export { requestReauth, setReauthHandler } from '@/api/reauth';
