import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  OPERATOR_HEADER,
  RETRY_429,
  askOperator,
  cachedOperatorCheck,
  checkOperator,
  createOperatorSecretSource,
  installOperatorHeader,
  MACHINE_HEADER,
  machineHeaderApplies,
  operatorHeaderApplies,
  operatorUrlPatterns,
  readSecretFile,
  type HeaderDetails,
  WORKSPACE_HEADER,
  with429Retry,
  workspaceOf,
} from "./operator";

// W13-12, W01-SEC-07a: the operator header goes only to W13's paths on the
// API's own origin, only from FounderOS's windows; the secret never leaves
// main otherwise.

const API = "http://127.0.0.1:8801";

test("operatorHeaderApplies: only the operator route, the Canopy routes and /canopy on the API origin", () => {
  for (const u of [
    `${API}/api/v1/fos/local/operator`,
    `${API}/api/v1/fos/canopy/status`,
    `${API}/canopy/`,
    `${API}/canopy/api/v1/sessions`,
    "ws://127.0.0.1:8801/canopy/socket/websocket?vsn=2.0.0",
  ]) {
    assert.equal(operatorHeaderApplies(u, API), true, u);
  }
  for (const u of [
    `${API}/api/v1/fos/home`,
    `${API}/api/v1/terminal/ws`,
    `${API}/canopyx`,
    `${API}/api/v1/fos/local/operatorx`,
    "http://127.0.0.1:8802/canopy/",
    "http://127.0.0.1:88010/canopy/",
    "http://localhost:8801/canopy/",
    "https://127.0.0.1:8801/canopy/",
    "http://evil.example/canopy/",
    "http://u:p@127.0.0.1:8801/canopy/",
    "http://127.0.0.1:5273/api/v1/fos/local/operator",
    "file:///canopy/",
  ]) {
    assert.equal(operatorHeaderApplies(u, API), false, u);
  }
});

test("the webRequest filter covers http and ws on the API host only", () => {
  const p = operatorUrlPatterns(API);
  assert.ok(p.every((x) => x.startsWith("http://127.0.0.1:8801/") || x.startsWith("ws://127.0.0.1:8801/")));
  assert.ok(p.some((x) => x.startsWith("ws://") && x.includes("/canopy")));
});

function hook(secret: string | null, trusted: number[]) {
  let listener: ((d: HeaderDetails, cb: (r: { requestHeaders: Record<string, string> }) => void) => void) | null = null;
  installOperatorHeader({
    webRequest: { onBeforeSendHeaders: (_f, l) => void (listener = l) },
    apiOrigin: () => API,
    secret: () => secret,
    isFounderOSContents: (id) => trusted.includes(id),
  });
  return (d: HeaderDetails) =>
    new Promise<Record<string, string>>((resolve) => listener!(d, (r) => resolve(r.requestHeaders)));
}

test("installOperatorHeader: added for FounderOS windows, dropped when a page forges it, absent elsewhere", async () => {
  const send = hook("s".repeat(43), [7]);
  assert.equal((await send({ url: `${API}/api/v1/fos/local/operator`, requestHeaders: {}, webContentsId: 7 }))[OPERATOR_HEADER], "s".repeat(43));
  // Another window (the desktop, a webview guest): none.
  assert.equal((await send({ url: `${API}/canopy/`, requestHeaders: {}, webContentsId: 8 }))[OPERATOR_HEADER], undefined);
  // A page that sets the header itself loses it.
  const forged = await send({ url: `${API}/canopy/`, requestHeaders: { "x-fos-operator": "guess" }, webContentsId: 8 });
  assert.deepEqual(Object.keys(forged).filter((k) => k.toLowerCase() === "x-fos-operator"), []);
  // Main's own request (no web contents) keeps what main set.
  assert.equal((await send({ url: `${API}/api/v1/fos/local/operator`, requestHeaders: { [OPERATOR_HEADER]: "main" } }))[OPERATOR_HEADER], "main");
  // No secret this launch: nothing is added.
  const none = hook(null, [7]);
  assert.equal((await none({ url: `${API}/canopy/`, requestHeaders: {}, webContentsId: 7 }))[OPERATOR_HEADER], undefined);
});

test("readSecretFile takes only a 0600 regular file with a usable secret", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-op-"));
  const f = path.join(dir, "operator-secret");
  fs.writeFileSync(f, "a".repeat(43) + "\n", { mode: 0o600 });
  assert.equal(readSecretFile(f), "a".repeat(43));
  fs.chmodSync(f, 0o644);
  assert.equal(readSecretFile(f), null, "readable by others");
  fs.chmodSync(f, 0o600);
  fs.writeFileSync(f, "short");
  assert.equal(readSecretFile(f), null, "too short");
  const l = path.join(dir, "link");
  fs.symlinkSync(f, l);
  assert.equal(readSecretFile(l), null, "a symlink");
  assert.equal(readSecretFile(path.join(dir, "missing")), null);
});

test("the secret source: generated per launch for the app's own server, else the dev stack's file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-op-"));
  const f = path.join(dir, "operator-secret");
  const own = createOperatorSecretSource({ own: true, file: f });
  assert.ok((own.current() ?? "").length >= 43);
  assert.equal(own.current(), own.forSidecar());
  assert.notEqual(createOperatorSecretSource({ own: true, file: f }).current(), own.current(), "per launch");
  const dev = createOperatorSecretSource({ own: false, file: f });
  assert.equal(dev.current(), null);
  fs.writeFileSync(f, "b".repeat(43), { mode: 0o600 });
  assert.equal(dev.current(), "b".repeat(43));
});

test("checkOperator: true only for {operator: true} with the header", async () => {
  const seen: Record<string, string>[] = [];
  const answer = (body: unknown, ok = true) => async (_u: string, init: { headers: Record<string, string> }) => {
    seen.push(init.headers);
    return { ok, status: ok ? 200 : 401, json: async () => body };
  };
  assert.equal(await checkOperator(API, "s".repeat(43), answer({ operator: true, reason: "ok" })), true);
  assert.equal(seen[0][OPERATOR_HEADER], "s".repeat(43));
  assert.equal(await checkOperator(API, "s".repeat(43), answer({ operator: false, reason: "not_install_operator" })), false);
  assert.equal(await checkOperator(API, "s".repeat(43), answer({ operator: "true" })), false);
  assert.equal(await checkOperator(API, "s".repeat(43), answer({}, false)), false);
  assert.equal(await checkOperator(API, null, answer({ operator: true })), false, "no secret, no call");
  assert.equal(seen.length, 4);
  assert.equal(await checkOperator(API, "s".repeat(43), async () => { throw new Error("down"); }), false);
});

test("checkOperator names the window's workspace: X-Workspace-ID for an id, nothing else; demo is false (W12-29)", async () => {
  const seen: Record<string, string>[] = [];
  const answer = (body: unknown) => async (_u: string, init: { headers: Record<string, string> }) => {
    seen.push(init.headers);
    return { ok: true, status: 200, json: async () => body };
  };
  const ws = "7c0f8a52-3c1e-4b8e-9d39-2a6f0f5b1d11";
  assert.equal(await checkOperator(API, "s".repeat(43), answer({ operator: false, reason: "demo_workspace" }), ws), false);
  assert.equal(seen[0][WORKSPACE_HEADER], ws);
  assert.equal(await checkOperator(API, "s".repeat(43), answer({ operator: true, reason: "ok" }), "not-a-workspace"), true);
  assert.equal(seen[1][WORKSPACE_HEADER], undefined);
  assert.equal(await checkOperator(API, "s".repeat(43), answer({ operator: true, reason: "ok" })), true);
  assert.equal(seen[2][WORKSPACE_HEADER], undefined);
  assert.equal(workspaceOf({ workspace: ws }), ws);
  assert.equal(workspaceOf({ workspace: 42 }), null);
  assert.equal(workspaceOf(null), null);
});

// T-24, Q-T-8: Terminals' routes get the operator header and this Mac's
// machine id for the workspace the request names; a page can forge neither.
test("terminals routes get the operator and machine headers from FounderOS windows only", async () => {
  const WS = "0193a1b2-c3d4-7e5f-8a6b-0000000000ff";
  const MAC = "0193a1b2-c3d4-7e5f-8a6b-0000000000a1";
  assert.equal(operatorHeaderApplies(`${API}/api/v1/fos/terminals/projects`, API), true);
  assert.equal(machineHeaderApplies(`${API}/api/v1/fos/terminals/projects`, API), true);
  assert.equal(machineHeaderApplies(`${API}/canopy/`, API), false);
  assert.equal(operatorHeaderApplies(`${API}/api/v1/fos/terminalsx`, API), false);
  assert.ok(operatorUrlPatterns(API).includes(`${API}/api/v1/fos/terminals/*`));
  let listener: ((d: HeaderDetails, cb: (r: { requestHeaders: Record<string, string> }) => void) => void) | null = null;
  installOperatorHeader({
    webRequest: { onBeforeSendHeaders: (_f, l) => void (listener = l) },
    apiOrigin: () => API,
    secret: () => "s".repeat(43),
    isFounderOSContents: (id) => id === 7,
    machineFor: (ws) => (ws === WS ? MAC : null),
  });
  const send = (d: HeaderDetails) => new Promise<Record<string, string>>((resolve) => listener!(d, (r) => resolve(r.requestHeaders)));
  const ok = await send({ url: `${API}/api/v1/fos/terminals/projects`, requestHeaders: { "X-Workspace-ID": WS }, webContentsId: 7 });
  assert.equal(ok[OPERATOR_HEADER], "s".repeat(43));
  assert.equal(ok[MACHINE_HEADER], MAC);
  // Another workspace, or none: the operator header only.
  const other = await send({ url: `${API}/api/v1/fos/terminals/projects`, requestHeaders: { "X-Workspace-ID": "0193a1b2-c3d4-7e5f-8a6b-000000000000" }, webContentsId: 7 });
  assert.equal(other[MACHINE_HEADER], undefined);
  // A page's own machine header is dropped, in a FounderOS window or not.
  const forged = await send({ url: `${API}/api/v1/fos/terminals/projects`, requestHeaders: { "x-fos-machine-id": MAC, "X-Workspace-ID": WS }, webContentsId: 8 });
  assert.deepEqual(Object.keys(forged).filter((k) => /x-fos-(machine-id|operator)/i.test(k)), []);
  // Not a terminals route: no machine header.
  const op = await send({ url: `${API}/api/v1/fos/local/operator`, requestHeaders: { "X-Workspace-ID": WS }, webContentsId: 7 });
  assert.equal(op[MACHINE_HEADER], undefined);
});

// A cold page load from loopback spends Go's per-IP limit (T-41's Electron
// run): main retries a 429, honouring Retry-After, at most 3 tries within
// 2 s, and never keeps a 429 as "not the operator".
function fakeClock() {
  let t = 1_000_000;
  const waits: number[] = [];
  return { now: () => t, sleep: async (ms: number) => void (waits.push(ms), (t += ms)), waits, advance: (ms: number) => void (t += ms) };
}
const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

test("with429Retry: honours Retry-After, at most 3 tries, all within 2 s", async () => {
  const clock = fakeClock();
  let n = 0;
  const r = await with429Retry(async () => (++n < 3 ? { status: 429, headers: headers({ "retry-after": "1" }) } : { status: 200 }), clock);
  assert.equal(r.status, 200);
  assert.equal(n, 3);
  assert.deepEqual(clock.waits, [1000, 1000], "Retry-After: 1 is a second");
  // Still 429 after 3 tries: the 429 comes back, no 4th try, and nothing past 2 s.
  const c2 = fakeClock();
  let m = 0;
  const last = await with429Retry(async () => (m++, { status: 429, headers: headers({ "retry-after": "5" }) }), c2);
  assert.equal(last.status, 429);
  assert.equal(m, 1, "a Retry-After past the 2 s ends the tries at once");
  assert.deepEqual(c2.waits, []);
  // Every try starts within 2 s of the first, and there are never more than 3.
  const c5 = fakeClock();
  const starts: number[] = [];
  const t0 = c5.now();
  await with429Retry(async () => (starts.push(c5.now() - t0), { status: 429, headers: headers({ "retry-after": "1" }) }), c5);
  assert.equal(starts.length, RETRY_429.tries);
  assert.ok(starts.every((s) => s <= RETRY_429.withinMs), `${starts}`);
  // No Retry-After: back off 250 then 500 ms.
  const c3 = fakeClock();
  let k = 0;
  await with429Retry(async () => (k++, { status: 429 }), c3);
  assert.equal(k, 3);
  assert.deepEqual(c3.waits, [250, 500]);
  // An HTTP date in Retry-After.
  const c4 = fakeClock();
  let d = 0;
  const at = new Date(c4.now() + 700).toUTCString();
  await with429Retry(async () => (++d < 2 ? { status: 429, headers: headers({ "retry-after": at }) } : { status: 200 }), c4);
  assert.ok(c4.waits[0]! <= 700 && c4.waits[0]! >= 0, `waited ${c4.waits}`);
  // Anything but 429 is never retried.
  for (const status of [200, 401, 403, 500, 503]) {
    let calls = 0;
    await with429Retry(async () => (calls++, { status }), fakeClock());
    assert.equal(calls, 1, `${status}`);
  }
});

test("askOperator: a 429 is retried; one that lasts is unsettled, not a no", async () => {
  const seen: number[] = [];
  const answers = (...statuses: number[]) => async () => {
    const status = statuses.shift() ?? 200;
    seen.push(status);
    return { ok: status === 200, status, headers: headers({ "retry-after": "1" }), json: async () => ({ operator: true, reason: "ok" }) };
  };
  assert.deepEqual(await askOperator(API, "s".repeat(43), answers(429, 429, 200), null, fakeClock()), { operator: true, settled: true });
  assert.deepEqual(seen, [429, 429, 200]);
  assert.deepEqual(await askOperator(API, "s".repeat(43), answers(429, 429, 429, 200), null, fakeClock()), { operator: false, settled: false });
  assert.deepEqual(await askOperator(API, "s".repeat(43), answers(503), null, fakeClock()), { operator: false, settled: false });
  assert.deepEqual(await askOperator(API, "s".repeat(43), async () => { throw new Error("down"); }, null, fakeClock()), { operator: false, settled: false });
  assert.deepEqual(await askOperator(API, "s".repeat(43), answers(401), null, fakeClock()), { operator: false, settled: true });
  assert.deepEqual(await askOperator(API, null, answers(200)), { operator: false, settled: true });
});

test("cachedOperatorCheck keeps a settled answer 2 s and never keeps a 429 as not the operator", async () => {
  const clock = fakeClock();
  const queue: { operator: boolean; settled: boolean }[] = [];
  let asked = 0;
  const check = cachedOperatorCheck(async () => (asked++, queue.shift() ?? { operator: true, settled: true }), { now: clock.now });
  // The cold load's 429 (after its retries): no for this call, asked again on the next.
  queue.push({ operator: false, settled: false });
  assert.equal(await check("1:ws", "ws"), false);
  assert.equal(await check("1:ws", "ws"), true, "the next call asks again");
  assert.equal(asked, 2);
  // A settled yes is kept for 2 s.
  assert.equal(await check("1:ws", "ws"), true);
  assert.equal(asked, 2);
  clock.advance(2001);
  queue.push({ operator: false, settled: true });
  assert.equal(await check("1:ws", "ws"), false, "a settled no after the 2 s");
  assert.equal(await check("1:ws", "ws"), false, "kept");
  assert.equal(asked, 3);
  // A 429 after a kept answer expires drops it rather than keeping the old one.
  clock.advance(2001);
  queue.push({ operator: false, settled: false });
  assert.equal(await check("1:ws", "ws"), false);
  assert.equal(await check("1:ws", "ws"), true);
  assert.equal(asked, 5);
  // Keys are separate.
  queue.push({ operator: false, settled: false });
  assert.equal(await check("2:ws", "ws"), false);
  assert.equal(await check("1:ws", "ws"), true);
});
