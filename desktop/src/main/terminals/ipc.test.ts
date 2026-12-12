// T-13 (and T-34's IPC half): fos:term:* refuses a webview or subframe
// sender, the BusinessOS desktop window, and any window not in local
// operator mode, on every channel and before the engine is touched; and the
// registry still equals window.fos (registry.test.ts).

import assert from "node:assert/strict";
import test from "node:test";
import { createTrustedIpc, REFUSED_SENDER, type DesktopSender, type SenderEventLike } from "../ipc/sender";
import { FOS_INVOKE_CHANNELS } from "../ipc/registry";
import { NOT_OPERATOR } from "../operator/operator";
import type { TerminalEngine } from "./engine";
import { fakePolicy } from "./harness/testing";
import { registerTermIpc } from "./ipc";
import { SEED_PRESETS } from "./presets";

const WEB = "http://127.0.0.1:5300";
const DESKTOP = "http://127.0.0.1:5273";
type Handler = (e: SenderEventLike, ...a: unknown[]) => unknown;

let nextWc = 1;
function wc(url: string) {
  const w = {
    id: nextWc++,
    sent: [] as { channel: string; payload: unknown }[],
    mainFrame: { url },
    send(channel: string, payload: unknown) {
      this.sent.push({ channel, payload });
    },
    isDestroyed: () => false,
    on: () => undefined,
  };
  return w;
}
const from = (w: ReturnType<typeof wc>, sub = false): SenderEventLike => ({
  senderFrame: sub ? { url: w.mainFrame.url } : w.mainFrame,
  sender: w as unknown as { mainFrame: unknown },
});

function setup(o: { operator?: boolean; desktopWc?: ReturnType<typeof wc> } = {}) {
  const handlers = new Map<string, Handler>();
  const ipc = { handle: (c: string, l: Handler) => void handlers.set(c, l), on: () => undefined };
  const desktop: DesktopSender = { origin: () => DESKTOP, isDesktopContents: (s) => s === o.desktopWc };
  const trusted = createTrustedIpc(ipc, () => WEB, desktop);
  const calls: string[] = [];
  const engine = new Proxy(
    {},
    {
      get: (_t, k) => {
        if (k === "onStatus" || k === "onNotice") return () => () => undefined;
        if (k === "available") return () => ({ ok: true });
        return (...a: unknown[]) => {
          calls.push(String(k));
          if (k === "open") return Promise.resolve({ sessionId: "00000000-0000-4000-8000-000000000001", pid: 1 });
          if (k === "attach") return Promise.resolve({ snapshot: "", seq: 0 });
          if (k === "list") return [];
          void a;
          return undefined;
        };
      },
    },
  ) as unknown as TerminalEngine;
  let operatorCalls = 0;
  registerTermIpc(trusted, {
    engine,
    isOperator: async () => {
      operatorCalls++;
      return o.operator !== false;
    },
    home: () => "/tmp",
    defaultCwd: async () => "/tmp",
    loginShell: () => "/bin/zsh",
    env: {},
    policy: () => fakePolicy(),
    presets: () => [...SEED_PRESETS],
    newUuid: () => "00000000-0000-4000-8000-000000000009",
  });
  return { handlers, calls, operatorCalls: () => operatorCalls };
}

const ID = "00000000-0000-4000-8000-000000000001";
const ARGS: Record<string, unknown> = {
  "fos:term:open": { cols: 80, rows: 24 },
  "fos:term:attach": { id: ID },
  "fos:term:detach": { id: ID },
  "fos:term:input": { id: ID, data: "ls\r" },
  "fos:term:resize": { id: ID, cols: 80, rows: 24 },
  "fos:term:focus": { id: ID },
  "fos:term:kill": { id: ID },
  "fos:term:launch": { presetId: "claude", prompt: "hi" },
  "fos:term:resume": { id: ID },
  "fos:term:fork": { id: ID },
  "fos:term:ports-kill": { pid: 1 },
  "fos:term:ports-visible": { visible: true },
};
const TERM = FOS_INVOKE_CHANNELS.filter((c) => c.startsWith("fos:term:"));

test("every fos:term channel is registered", () => {
  const { handlers } = setup();
  assert.deepEqual([...handlers.keys()].filter((c) => c.startsWith("fos:term:")).sort(), [...TERM].sort());
});

test("refuses webview sender", async () => {
  const { handlers, calls, operatorCalls } = setup();
  const page = wc(WEB);
  for (const c of TERM) {
    // A subframe (an iframe, a webview's guest) of the FounderOS window.
    await assert.rejects(async () => handlers.get(c)!(from(page, true), ARGS[c] ?? {}), new RegExp(REFUSED_SENDER.slice(0, 20)), c);
    // A page the window navigated to elsewhere.
    await assert.rejects(async () => handlers.get(c)!(from(wc("https://evil.example")), ARGS[c] ?? {}), /Refused/, c);
  }
  assert.deepEqual(calls, []);
  assert.equal(operatorCalls(), 0);
});

test("refuses desktop-window origin", async () => {
  const desk = wc(DESKTOP);
  const { handlers, calls } = setup({ desktopWc: desk });
  for (const c of TERM) {
    await assert.rejects(async () => handlers.get(c)!(from(desk), ARGS[c] ?? {}), /Refused/, c);
  }
  assert.deepEqual(calls, []);
});

test("refuses non-operator", async () => {
  const { handlers, calls, operatorCalls } = setup({ operator: false });
  const page = wc(WEB);
  for (const c of TERM) {
    if (c === "fos:term:available") {
      const r = (await handlers.get(c)!(from(page), {})) as { ok: boolean; reason?: string };
      assert.equal(r.ok, false);
      assert.match(r.reason ?? "", /on this Mac/);
      continue;
    }
    await assert.rejects(async () => handlers.get(c)!(from(page), ARGS[c] ?? {}), new RegExp(NOT_OPERATOR.slice(0, 30)), c);
  }
  assert.deepEqual(calls, [], "the engine was never touched");
  assert.equal(operatorCalls(), TERM.length, "the operator check ran on every call");
});

test("launch refused without operator", async () => {
  const { handlers, calls } = setup({ operator: false });
  await assert.rejects(async () => handlers.get("fos:term:launch")!(from(wc(WEB)), { presetId: "claude" }), /owner|this Mac/);
  assert.deepEqual(calls, []);
});

test("an operator window gets a session; no shell or env from the page is used", async () => {
  const { handlers, calls } = setup();
  const page = wc(WEB);
  const r = (await handlers.get("fos:term:open")!(from(page), { cols: 80, rows: 24, shell: "/bin/evil", env: { X: "1" } })) as { sessionId: string };
  assert.equal(r.sessionId, ID);
  assert.deepEqual(calls, ["open"]);
  // A cwd outside home is refused.
  await assert.rejects(async () => handlers.get("fos:term:open")!(from(page), { cols: 80, rows: 24, cwd: "/etc" }), /inside your home folder/);
  // A session id that isn't a uuid is refused before the engine.
  await assert.rejects(async () => handlers.get("fos:term:input")!(from(page), { id: "../x", data: "a" }), /isn't running/);
  await assert.rejects(async () => handlers.get("fos:term:input")!(from(page), { id: ID, data: "x".repeat(64 * 1024 + 1) }), /64 KB/);
});
