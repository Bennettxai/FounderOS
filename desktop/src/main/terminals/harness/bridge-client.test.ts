// T-54: Electron main's end of the HarnessBridge: it dials with the operator
// secret and session, answers launch, prompt and stop through the launcher,
// pushes state, refuses guest-rooted launches, and reconnects.

import assert from "node:assert/strict";
import test from "node:test";
import { BridgeClient, bridgeUrl, GUEST_REFUSED, type BridgeLaunch, type HarnessLauncher, type SocketLike } from "./bridge-client";

const WS = "0193a1b2-c3d4-7e5f-8a6b-0000000000ff";
const PRESET = "0193a1b2-c3d4-7e5f-8a6b-0000000000ee";

class FakeSocket implements SocketLike {
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string, readonly headers: Record<string, string>) {}
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
  deliver(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

function setup(secret: string | null = "s".repeat(40)) {
  const sockets: FakeSocket[] = [];
  const launched: [string, BridgeLaunch][] = [];
  const prompted: string[] = [];
  let stateCb: Parameters<HarnessLauncher["onState"]>[0] | null = null;
  const timers: (() => void)[] = [];
  const launcher: HarnessLauncher = {
    launch: async (ws, r) => {
      if (r.preset_id === "0193a1b2-c3d4-7e5f-8a6b-000000000bad") throw new Error("That agent isn't installed on this Mac.");
      launched.push([ws, r]);
      return { sessionId: "sess-1" };
    },
    prompt: async (_ws, id, text) => void prompted.push(`${id}:${text}`),
    stop: async () => {},
    onState: (cb) => {
      stateCb = cb;
      return () => (stateCb = null);
    },
  };
  const client = new BridgeClient({
    apiUrl: "http://127.0.0.1:8001",
    secret: () => secret,
    cookie: async () => "better-auth.session_token=abc",
    connect: (url, headers) => {
      const s = new FakeSocket(url, headers);
      sockets.push(s);
      return s;
    },
    launcher,
    setTimeout: (fn) => void timers.push(fn),
  });
  return { client, sockets, launched, prompted, state: () => stateCb, timers };
}

const tick = () => new Promise((r) => setImmediate(r));

test("dials with the operator secret and answers launch, prompt and stop", async () => {
  const { client, sockets, launched, prompted, state } = setup();
  assert.equal(await client.start(), true);
  const s = sockets[0];
  assert.equal(s.url, "ws://127.0.0.1:8001/api/v1/fos/local/harness/ws");
  assert.equal(s.headers["X-FOS-Operator"], "s".repeat(40));
  assert.match(s.headers.Cookie, /session_token/);
  s.onopen?.();
  assert.deepEqual(s.sent[0], { t: "hello", v: 1 });
  s.deliver({ t: "req", id: "r1", op: "launch", workspace_id: WS, launch: { term_workspace_id: "tw", preset_id: PRESET, prompt: "fix $(it)", initiator: { kind: "owner" } } });
  await tick();
  assert.deepEqual(launched, [[WS, { term_workspace_id: "tw", preset_id: PRESET, prompt: "fix $(it)", initiator: { kind: "owner" } }]]);
  assert.deepEqual(s.sent[1], { t: "res", id: "r1", ok: true, session_id: "sess-1" });
  s.deliver({ t: "req", id: "r2", op: "prompt", workspace_id: WS, session_id: "sess-1", text: "next" });
  s.deliver({ t: "req", id: "r3", op: "stop", workspace_id: WS, session_id: "sess-1" });
  await tick();
  assert.deepEqual(prompted, ["sess-1:next"]);
  assert.deepEqual(s.sent.slice(2), [{ t: "res", id: "r2", ok: true }, { t: "res", id: "r3", ok: true }]);
  state()!({ sessionId: "sess-1", state: "exited", code: 0 });
  assert.deepEqual(s.sent.at(-1), { t: "state", session_id: "sess-1", state: "exited", code: 0 });
  // The launcher's refusal comes back as an error answer.
  s.deliver({ t: "req", id: "r4", op: "launch", workspace_id: WS, launch: { term_workspace_id: "tw", preset_id: "0193a1b2-c3d4-7e5f-8a6b-000000000bad", initiator: { kind: "owner" } } });
  await tick();
  assert.deepEqual(s.sent.at(-1), { t: "res", id: "r4", ok: false, error: { code: "refused", message: "That agent isn't installed on this Mac." } });
});

test("refuses a guest-rooted launch before the launcher", async () => {
  const { client, sockets, launched } = setup();
  await client.start();
  const s = sockets[0];
  s.onopen?.();
  for (const initiator of [{ kind: "guest" }, { kind: "dispatch", guest_text: true }]) {
    s.deliver({ t: "req", id: "g", op: "launch", workspace_id: WS, launch: { term_workspace_id: "tw", preset_id: PRESET, initiator } });
  }
  s.deliver({ t: "req", id: "n", op: "launch", workspace_id: "not-a-uuid", launch: {} });
  await tick();
  assert.deepEqual(launched, []);
  assert.deepEqual(s.sent.slice(1).map((m) => (m.error as { code: string }).code), ["guest", "guest", "invalid"]);
  assert.equal((s.sent[1].error as { message: string }).message, GUEST_REFUSED);
});

test("no secret, no dial; a drop reconnects; stop stays stopped", async () => {
  const none = setup(null);
  assert.equal(await none.client.start(), false);
  assert.equal(none.sockets.length, 0);
  const { client, sockets, timers } = setup();
  await client.start();
  sockets[0].onopen?.();
  assert.equal(client.connected, true);
  sockets[0].onclose?.();
  assert.equal(client.connected, false);
  assert.equal(timers.length, 1);
  timers[0]();
  await tick();
  assert.equal(sockets.length, 2);
  client.stop();
  assert.equal(timers.length, 1);
  assert.equal(bridgeUrl("https://x.example/"), "wss://x.example/api/v1/fos/local/harness/ws");
});
