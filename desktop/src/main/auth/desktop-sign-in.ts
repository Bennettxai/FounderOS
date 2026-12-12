// Deep-link sign-in with state and PKCE (W01-SEC-05g, research 06 F-10).
//
// Upstream installed any `founderos://auth/callback?token=<session>` as the
// app's session cookie, and so did the dev relay on 127.0.0.1:43821: any web
// page could sign the app into an attacker's account (login CSRF), and the
// user would then work inside it. Now:
// - a sign-in the app starts gets a random `state` and a PKCE S256 verifier,
//   kept only in this process's memory for 10 minutes and usable once;
// - a callback is accepted only as `?code=&state=` with a state the app
//   issued; the main process then posts the code with its verifier to
//   POST /api/v1/fos/auth/desktop/exchange, which creates the session;
// - `?token=` callbacks, unknown or reused states, and callbacks with no
//   state are dropped, and the cookie jar is never touched.
//
// The server half (the one-time code in upstream's Google callback and the
// exchange route) is W01's backend work in desktop/backend-go; until it
// lands, the app starts no desktop sign-in, so every callback is dropped
// (BLOCKERS.md). Email sign-in in the window is unaffected.
//
// No electron import, so the tests run under plain Node.

import { createHash, randomBytes } from "node:crypto";

export const SIGN_IN_TTL_MS = 10 * 60 * 1000;
export const DESKTOP_EXCHANGE_PATH = "/api/v1/fos/auth/desktop/exchange";

export function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function pkceChallenge(verifier: string): string {
  return base64url(createHash("sha256").update(verifier).digest());
}

export interface SignInStart {
  state: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
}

export interface SignInStore {
  begin(): SignInStart;
  // The verifier for a state the app issued, once; null otherwise.
  take(state: string): string | null;
  size(): number;
}

export function createSignInStore(opts: { now?: () => number; random?: (n: number) => Buffer; ttlMs?: number } = {}): SignInStore {
  const now = opts.now ?? Date.now;
  const random = opts.random ?? randomBytes;
  const ttl = opts.ttlMs ?? SIGN_IN_TTL_MS;
  const pending = new Map<string, { verifier: string; at: number }>();
  const prune = () => {
    for (const [state, p] of pending) if (now() - p.at > ttl) pending.delete(state);
  };
  return {
    begin() {
      prune();
      const state = base64url(random(32));
      const verifier = base64url(random(32));
      pending.set(state, { verifier, at: now() });
      return { state, codeChallenge: pkceChallenge(verifier), codeChallengeMethod: "S256" };
    },
    take(state) {
      prune();
      const p = pending.get(state);
      if (!p) return null;
      pending.delete(state);
      return p.verifier;
    },
    size() {
      prune();
      return pending.size;
    },
  };
}

export type CallbackDecision =
  | { kind: "drop"; reason: string }
  | { kind: "exchange"; code: string; verifier: string };

const CODE = /^[A-Za-z0-9._~-]{16,512}$/;

// What to do with an auth callback's query (deep link or dev relay).
export function decideAuthCallback(params: URLSearchParams, store: SignInStore): CallbackDecision {
  if (params.has("token")) return { kind: "drop", reason: "token callbacks are not accepted" };
  const state = params.get("state") ?? "";
  const code = params.get("code") ?? "";
  if (!state) return { kind: "drop", reason: "no state" };
  if (!CODE.test(code)) return { kind: "drop", reason: "no valid code" };
  const verifier = store.take(state);
  if (!verifier) return { kind: "drop", reason: "unknown or used state" };
  return { kind: "exchange", code, verifier };
}

export type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json?: () => Promise<unknown> }>;

// W01-SEC-06b: an account with two-step sign-in gets a challenge instead of
// the session (200 {mfa_required, challenge}); the web sign-in page takes the
// code in the same cookie jar.
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

// Post the code and verifier; the server sets the session cookie on the
// response (main passes a fetch that stores cookies in the app's session).
export async function exchangeSignInCode(
  apiUrl: string,
  code: string,
  verifier: string,
  fetcher: Fetcher,
): Promise<{ ok: boolean; status: number; challenge?: string }> {
  const res = await fetcher(`${apiUrl.replace(/\/+$/, "")}${DESKTOP_EXCHANGE_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier }),
  });
  if (res.status === 200 && res.json) {
    const body = (await res.json().catch(() => null)) as { mfa_required?: unknown; challenge?: unknown } | null;
    if (body?.mfa_required === true && typeof body.challenge === "string" && CHALLENGE.test(body.challenge)) {
      return { ok: true, status: res.status, challenge: body.challenge };
    }
  }
  return { ok: res.ok, status: res.status };
}
