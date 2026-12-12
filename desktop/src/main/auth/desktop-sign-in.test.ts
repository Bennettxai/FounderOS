import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  DESKTOP_EXCHANGE_PATH,
  base64url,
  createSignInStore,
  decideAuthCallback,
  exchangeSignInCode,
  pkceChallenge,
} from "./desktop-sign-in";

// W01-SEC-05g, desktop half: only a callback carrying a state this process
// issued is ever exchanged; tokens and unknown states are dropped.

const q = (s: string) => new URLSearchParams(s);
const CODE = "c0de-0123456789abcdef";

test("an unsolicited ?token= is dropped, even next to a valid state", () => {
  const store = createSignInStore();
  const { state } = store.begin();
  assert.deepEqual(decideAuthCallback(q("token=attacker-session"), store), { kind: "drop", reason: "token callbacks are not accepted" });
  assert.equal(decideAuthCallback(q(`token=x&code=${CODE}&state=${state}`), store).kind, "drop");
  assert.equal(store.size(), 1, "the real sign-in is still pending");
});

test("?code=&state= with a state the app never issued, or no state, is dropped", () => {
  const store = createSignInStore();
  assert.deepEqual(decideAuthCallback(q(`code=${CODE}&state=y`), store), { kind: "drop", reason: "unknown or used state" });
  assert.deepEqual(decideAuthCallback(q(`code=${CODE}`), store), { kind: "drop", reason: "no state" });
  assert.deepEqual(decideAuthCallback(q(""), store), { kind: "drop", reason: "no state" });
});

test("the issued state is accepted once, with its verifier, and never again", () => {
  const store = createSignInStore();
  const start = store.begin();
  assert.equal(start.codeChallengeMethod, "S256");
  const first = decideAuthCallback(q(`code=${CODE}&state=${start.state}`), store);
  assert.equal(first.kind, "exchange");
  if (first.kind !== "exchange") return;
  assert.equal(first.code, CODE);
  assert.equal(pkceChallenge(first.verifier), start.codeChallenge, "S256 of the verifier is the challenge");
  assert.equal(decideAuthCallback(q(`code=${CODE}&state=${start.state}`), store).kind, "drop", "reuse");
});

test("a pending sign-in expires after 10 minutes", () => {
  let now = 1_000_000;
  const store = createSignInStore({ now: () => now });
  const { state } = store.begin();
  now += 10 * 60 * 1000 + 1;
  assert.equal(decideAuthCallback(q(`code=${CODE}&state=${state}`), store).kind, "drop");
});

test("a malformed code is dropped", () => {
  const store = createSignInStore();
  const { state } = store.begin();
  assert.equal(decideAuthCallback(q(`code=short&state=${state}`), store).kind, "drop");
});

test("states and verifiers are 32 random bytes, base64url, and S256 is RFC 7636's", () => {
  const store = createSignInStore();
  const a = store.begin();
  const b = store.begin();
  assert.notEqual(a.state, b.state);
  assert.match(a.state, /^[A-Za-z0-9_-]{43}$/);
  // RFC 7636 appendix B.
  assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  assert.equal(base64url(createHash("sha256").update("x").digest()).includes("="), false);
});

test("the exchange posts the code and verifier to the FounderOS route", async () => {
  const calls: { url: string; body: string }[] = [];
  const res = await exchangeSignInCode("http://127.0.0.1:8801/", CODE, "verifier", async (url, init) => {
    calls.push({ url, body: init.body });
    return { ok: true, status: 200 };
  });
  assert.deepEqual(res, { ok: true, status: 200 });
  assert.deepEqual(calls, [{ url: `http://127.0.0.1:8801${DESKTOP_EXCHANGE_PATH}`, body: JSON.stringify({ code: CODE, code_verifier: "verifier" }) }]);
});

test("an MFA answer from the exchange carries the challenge for the web code step (W01-SEC-06b)", async () => {
  const ch = "A".repeat(43);
  const res = await exchangeSignInCode("http://127.0.0.1:8801", CODE, "verifier", async () => ({
    ok: true,
    status: 200,
    json: async () => ({ mfa_required: true, challenge: ch }),
  }));
  assert.deepEqual(res, { ok: true, status: 200, challenge: ch });
  // A malformed challenge is never handed on.
  const bad = await exchangeSignInCode("http://127.0.0.1:8801", CODE, "verifier", async () => ({
    ok: true,
    status: 200,
    json: async () => ({ mfa_required: true, challenge: "x/../../evil" }),
  }));
  assert.equal(bad.challenge, undefined);
  // 204 (signed in) reads no body.
  assert.deepEqual(await exchangeSignInCode("http://127.0.0.1:8801", CODE, "verifier", async () => ({ ok: true, status: 204 })), { ok: true, status: 204 });
});
