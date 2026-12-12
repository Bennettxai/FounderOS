// Q-T-8: this Mac's own_machine row is registered through M06's route once
// per workspace, kept in main (0600, the token only encrypted), reused while
// it's live, and registered again once it's gone.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileMachineStore, machineIdFor, MachineRegistry, setMachineRegistry } from "./machine";

const WS = "0193a1b2-c3d4-7e5f-8a6b-0000000000ff";
const MAC = "0193a1b2-c3d4-7e5f-8a6b-0000000000a1";
const MAC2 = "0193a1b2-c3d4-7e5f-8a6b-0000000000a2";

function fakeApi(opts: { live?: Set<string>; signedIn?: boolean } = {}) {
  const calls: { method: string; url: string; headers: Record<string, string>; body?: unknown }[] = [];
  const live = opts.live ?? new Set<string>();
  let next = [MAC, MAC2];
  const fetch = async (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ method: init.method ?? "GET", url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/api/v1/fos/compute/machines")) {
      const id = next.shift()!;
      live.add(id);
      return { status: 201, json: async () => ({ computer: { id, kind: "own_machine", status: "waiting" }, token: "fos_mt_secret_token" }) };
    }
    const id = url.split("/").pop()!;
    return live.has(id) ? { status: 200, json: async () => ({ id, kind: "own_machine", status: "waiting" }) } : { status: 404, json: async () => ({}) };
  };
  return { calls, live, fetch };
}

function tempStore() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fos-mac-")), "terminals");
  return { dir, store: fileMachineStore(dir) };
}

test("registers once through M06's route and keeps the id in main, 0600", async () => {
  const { dir, store } = tempStore();
  const api = fakeApi();
  const reg = new MachineRegistry({
    apiUrl: "http://127.0.0.1:8001/",
    store,
    sessionCookie: async () => "better-auth.session_token=abc",
    fetch: api.fetch,
    hostname: () => "Brodys-MacBook.local",
    encrypt: (t) => Buffer.from(`enc:${t}`).toString("base64"),
  });
  assert.equal(reg.idFor(WS), null);
  const [a, b] = await Promise.all([reg.ensure(WS), reg.ensure(WS)]);
  assert.equal(a, MAC);
  assert.equal(b, MAC);
  const posts = api.calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 1, "two opens at once register once");
  assert.equal(posts[0].url, "http://127.0.0.1:8001/api/v1/fos/compute/machines");
  assert.deepEqual(posts[0].body, { name: "Brodys-MacBook", platform: "macos", role: "general" });
  assert.equal(posts[0].headers["x-workspace-id"], WS);
  assert.equal(reg.idFor(WS), MAC);
  // On disk: 0600 in a 0700 folder; the token only encrypted.
  const file = path.join(dir, "machines.json");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const text = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(text, /fos_mt_secret_token/);
  assert.equal(Buffer.from(JSON.parse(text)[WS].token, "base64").toString(), "enc:fos_mt_secret_token");
  // Reused afterwards with no POST.
  assert.equal(await reg.ensure(WS), MAC);
  assert.equal(api.calls.filter((c) => c.method === "POST").length, 1);
  // The header's lookup reads the registry main installed.
  setMachineRegistry(reg);
  assert.equal(machineIdFor(WS), MAC);
  assert.equal(machineIdFor("not-a-workspace"), null);
  setMachineRegistry(null);
});

test("a removed row is registered again; no encryption drops the token; signed out refuses", async () => {
  const { store } = tempStore();
  store.set(WS, { machineId: MAC });
  const api = fakeApi(); // MAC isn't live any more: GET answers 404
  const reg = new MachineRegistry({
    apiUrl: "http://127.0.0.1:8001",
    store,
    sessionCookie: async () => "c=1",
    fetch: async (url, init) => (url.endsWith("/machines") ? { status: 201, json: async () => ({ computer: { id: MAC2, kind: "own_machine" }, token: "t" }) } : api.fetch(url, init)),
    hostname: () => "",
    encrypt: () => null,
  });
  assert.equal(await reg.ensure(WS), MAC2);
  assert.deepEqual(store.get(WS), { machineId: MAC2 });
  const out = new MachineRegistry({ apiUrl: "http://x", store, sessionCookie: async () => null, fetch: api.fetch, hostname: () => "m", encrypt: () => null });
  await assert.rejects(out.ensure(WS), /Sign in/);
  // A store file others can read is ignored.
  const { dir, store: s2 } = tempStore();
  s2.set(WS, { machineId: MAC });
  fs.chmodSync(path.join(dir, "machines.json"), 0o644);
  assert.equal(s2.get(WS), null);
});

// Upstream's CSRF double submit: the registration POST carries the
// csrf_token cookie's value in x-csrf-token (a real Go server answers 403
// csrf_header_missing without it; T-17's Electron case against a real server
// found that).
test("the registration POST carries the CSRF token", async () => {
  const { store } = tempStore();
  const api = fakeApi();
  const reg = new MachineRegistry({
    apiUrl: "http://127.0.0.1:8001",
    store,
    csrf: async () => "csrf-abc",
    sessionCookie: async () => "better-auth.session_token=abc; csrf_token=csrf-abc",
    fetch: api.fetch,
    hostname: () => "mac",
    encrypt: () => null,
  });
  await reg.ensure(WS);
  const post = api.calls.find((c) => c.method === "POST")!;
  assert.equal(post.headers["x-csrf-token"], "csrf-abc");
});

// A cold page load from loopback spends Go's per-IP limit: the registration
// carries this launch's operator secret (so Go skips that count for it) and
// a 429 is retried, honouring Retry-After, within 2 s.
test("the registration POST carries the operator secret and retries a 429", async () => {
  const { store } = tempStore();
  const api = fakeApi();
  let limited = 2;
  const waits: number[] = [];
  let t = 0;
  const reg = new MachineRegistry({
    apiUrl: "http://127.0.0.1:8001",
    store,
    sessionCookie: async () => "better-auth.session_token=abc",
    fetch: async (url, init) => {
      if (init.method === "POST" && limited-- > 0) {
        api.calls.push({ method: "POST", url, headers: init.headers });
        return { status: 429, headers: { get: (n: string) => (n.toLowerCase() === "retry-after" ? "1" : null) }, json: async () => ({ error: "rate_limit_exceeded" }) };
      }
      return api.fetch(url, init);
    },
    operatorSecret: () => "o".repeat(43),
    hostname: () => "mac",
    encrypt: () => null,
    retry: { now: () => t, sleep: async (ms) => void (waits.push(ms), (t += ms)) },
  });
  assert.equal(await reg.ensure(WS), MAC);
  const posts = api.calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 3);
  for (const p of posts) assert.equal(p.headers["X-FOS-Operator"], "o".repeat(43));
  assert.deepEqual(waits, [1000, 1000]);
  // Without a secret (no operator mode) nothing is added.
  const { store: s2 } = tempStore();
  const api2 = fakeApi();
  await new MachineRegistry({ apiUrl: "http://x", store: s2, sessionCookie: async () => "c=1", fetch: api2.fetch, operatorSecret: () => null, hostname: () => "m", encrypt: () => null }).ensure(WS);
  assert.equal(api2.calls.find((c) => c.method === "POST")!.headers["X-FOS-Operator"], undefined);
});
