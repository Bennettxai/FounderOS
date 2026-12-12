import type { Page, Route } from '@playwright/test';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for W01-SEC-06's routes (docs/founderos/openapi/platform.yaml):
 * the caller's MFA state, enrolment, recovery codes, re-auth, and the sign-in
 * challenge. The default is a member with two-step sign-in off and not
 * required, which leaves every other spec as it was.
 *
 * The authenticator app is simulated: E2E_TOTP is the code it shows. With
 * MFA on, sign-in answers a challenge and POST /fos/auth/mfa/verify takes the
 * code or an unused recovery code. The FreshAuth routes (turning MFA off, new
 * recovery codes) answer 401 reauth_required until POST /fos/account/reauth
 * passes, as the server does after ten minutes.
 */
export type MfaMockOptions = {
  /** A verified factor is on. Default false. */
  enrolled?: boolean;
  /** The account owns or administers a workspace (D26). Default false. */
  required?: boolean;
  /** The server can store a factor (TOKEN_ENCRYPTION_KEY). Default true. */
  available?: boolean;
  /** The recovery codes when enrolled. Default E2E_RECOVERY_CODES. */
  codes?: string[];
  /** The session is a fresh sign-in (FreshAuth routes pass). Default false. */
  fresh?: boolean;
};

export type MfaMockState = { enrolled: boolean; required: boolean; available: boolean; codes: string[]; used: Set<string>; fresh: boolean; pending: boolean };

/** The code the simulated authenticator app shows. */
export const E2E_TOTP = '246810';
/** The base32 setup key the mock hands out. */
export const E2E_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
export const E2E_CHALLENGE = 'e2e-challenge-0123456789abcdefghijklmnopqrs';
export const E2E_RECOVERY_CODES = Array.from({ length: 10 }, (_, i) => `rcv${i}a-bcd${i}e`);

export function withMfa(mfa: MfaMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, mfa } as MockApiOptions;
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const CSRF = 'e2e-csrf-token';

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id, if-match',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    vary: 'Origin',
  };
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
const empty = (route: Route, status = 204) => route.fulfill({ status, headers: cors(route) });
const fail = (route: Route, status: number, code: string, message: string) => json(route, { error: { code, message, ref: 'e2e' } }, status);

export async function mfaMock(page: Page, api: MockApi & { mfa?: MfaMockState }, opts: MockApiOptions & { mfa?: MfaMockOptions }, user: { email: string; password: string }) {
  const o = opts.mfa ?? {};
  const st: MfaMockState = {
    enrolled: o.enrolled ?? false,
    required: o.required ?? false,
    available: o.available ?? true,
    codes: o.codes ?? E2E_RECOVERY_CODES,
    used: new Set(),
    fresh: o.fresh ?? false,
    pending: false,
  };
  api.mfa = st;
  const known = [
    'GET /api/v1/fos/account/mfa',
    'POST /api/v1/fos/account/mfa/totp',
    'DELETE /api/v1/fos/account/mfa/totp',
    'POST /api/v1/fos/account/mfa/totp/confirm',
    'POST /api/v1/fos/account/mfa/recovery-codes',
    'POST /api/v1/fos/account/reauth',
    'POST /api/v1/fos/auth/mfa/verify',
    'POST /api/v1/auth/sign-in/email',
  ];
  await page.route(`${API_URL}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (!known.includes(key)) return route.fallback();
    let body: Record<string, string>;
    try {
      body = (req.postDataJSON() as Record<string, string> | null) ?? {};
    } catch {
      body = {};
    }
    if (key === 'POST /api/v1/auth/sign-in/email') {
      // Only an account with MFA on answers differently; the rest is the main mock's.
      if (!st.enrolled || body.email !== user.email || body.password !== user.password) return route.fallback();
      api.calls.push({ method: req.method(), url, headers: req.headers(), body });
      return json(route, { mfa_required: true, challenge: E2E_CHALLENGE, methods: ['totp', 'recovery_code'], expires_in: 300 });
    }
    api.calls.push({ method: req.method(), url, headers: req.headers(), body });
    if (req.method() !== 'GET' && req.headers()['x-csrf-token'] !== CSRF) return json(route, { error: 'CSRF token missing in header', code: 'csrf_header_missing' }, 403);
    if (key === 'POST /api/v1/fos/auth/mfa/verify') {
      if (body.challenge !== E2E_CHALLENGE) return fail(route, 404, 'challenge_expired', 'This sign-in has expired. Sign in again.');
      const code = String(body.code ?? '').trim().toLowerCase();
      const recovery = st.codes.includes(code) && !st.used.has(code);
      if (code !== E2E_TOTP && !recovery) return fail(route, 400, 'invalid_code', "That code didn't work. Check your authenticator app and try again.");
      if (recovery) st.used.add(code);
      api.state.signedIn = true;
      st.fresh = true;
      return empty(route);
    }
    if (!api.state.signedIn) return json(route, { error: { code: 'unauthenticated', message: 'Sign in to continue.', ref: 'e2e' } }, 401);
    switch (key) {
      case 'GET /api/v1/fos/account/mfa':
        return json(route, {
          enrolled: st.enrolled,
          pending: st.pending,
          verified_at: st.enrolled ? '2026-11-25T10:00:00Z' : null,
          recovery_codes_left: st.enrolled ? st.codes.filter((c) => !st.used.has(c)).length : 0,
          required: st.required,
          available: st.available,
        });
      case 'POST /api/v1/fos/account/mfa/totp':
        if (!st.available) return fail(route, 503, 'not_configured', 'Two-step sign-in (TOKEN_ENCRYPTION_KEY) is not set up.');
        if (st.enrolled) return fail(route, 409, 'mfa_enabled', 'Two-step sign-in is already on. Turn it off first to set up a new app.');
        st.pending = true;
        return json(route, {
          otpauth_uri: `otpauth://totp/FounderOS:${encodeURIComponent(user.email)}?secret=${E2E_TOTP_SECRET}&issuer=FounderOS&algorithm=SHA1&digits=6&period=30`,
          secret: E2E_TOTP_SECRET,
          issuer: 'FounderOS',
          account: user.email,
          digits: 6,
          period: 30,
        });
      case 'POST /api/v1/fos/account/mfa/totp/confirm':
        if (!st.pending) return fail(route, 409, 'mfa_not_started', 'Start setting up two-step sign-in first.');
        if (String(body.code) !== E2E_TOTP) return fail(route, 400, 'invalid_code', "That code didn't work. Check your authenticator app and try again.");
        st.enrolled = true;
        st.pending = false;
        st.used.clear();
        st.fresh = true;
        return json(route, { recovery_codes: st.codes });
      case 'POST /api/v1/fos/account/reauth': {
        const pwOK = body.password === user.password;
        const codeOK = !st.enrolled || body.code === E2E_TOTP;
        if (!pwOK || !codeOK) return fail(route, 400, 'reauth_failed', st.enrolled ? "That password or code didn't work." : "That password didn't work.");
        st.fresh = true;
        return empty(route);
      }
      case 'POST /api/v1/fos/account/mfa/recovery-codes':
        if (!st.fresh) return fail(route, 401, 'reauth_required', "Confirm it's you to do this.");
        st.codes = st.codes.map((c) => `n${c.slice(1)}`);
        st.used.clear();
        return json(route, { recovery_codes: st.codes });
      case 'DELETE /api/v1/fos/account/mfa/totp':
        if (!st.fresh) return fail(route, 401, 'reauth_required', "Confirm it's you to do this.");
        if (!st.enrolled) return fail(route, 404, 'not_found', 'Not found.');
        st.enrolled = false;
        return empty(route);
    }
    return route.fallback();
  });
}
