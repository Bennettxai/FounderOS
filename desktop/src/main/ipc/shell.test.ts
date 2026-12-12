import assert from "node:assert/strict";
import test from "node:test";
import { createTrustedIpc, REFUSED_SENDER, type IpcMainLike, type SenderEventLike } from "./sender";
import { setupShellHandlers } from "./shell";
import { createBackgroundSetter } from "../window-background";

// W02-18 and W02-19's handlers, registered the way ipc/index.ts does: through
// the sender check, so a subframe (the MIOSA viewer, any iframe) is refused.

function fakeIpcMain() {
  const handlers = new Map<string, (event: SenderEventLike, ...args: unknown[]) => unknown>();
  const ipc: IpcMainLike = {
    handle: (channel, listener) => void handlers.set(channel, listener),
    on: () => undefined,
  };
  return { ipc, handlers };
}

const mainFrame = { url: "http://127.0.0.1:8801/settings/appearance" };
const fromMain: SenderEventLike = { senderFrame: mainFrame, sender: { mainFrame } };
const subframe = { url: "http://127.0.0.1:8801/viewer" };
const fromSubframe: SenderEventLike = { senderFrame: subframe, sender: { mainFrame } };
const elsewhere = { url: "https://evil.example/" };
const fromElsewhere: SenderEventLike = { senderFrame: elsewhere, sender: { mainFrame: elsewhere } };

test("shell handlers apply for the main frame and refuse a subframe or another origin", async () => {
  const { ipc, handlers } = fakeIpcMain();
  const applied: string[] = [];
  let retries = 0;
  setupShellHandlers(createTrustedIpc(ipc, () => "http://127.0.0.1:8801"), {
    setWindowBackground: createBackgroundSetter({
      window: () => ({ setBackgroundColor: (c: string) => applied.push(c), isDestroyed: () => false }),
      userData: "/nowhere",
      write: () => {},
    }).set,
    retryServer: async () => {
      retries++;
      return { ok: true };
    },
  });
  assert.deepEqual([...handlers.keys()].sort(), ["shell:server-retry", "shell:set-window-background"]);
  const bg = handlers.get("shell:set-window-background")!;
  assert.equal(bg(fromMain, "#e8e8eb"), "#e8e8eb");
  assert.deepEqual(applied, ["#e8e8eb"]);
  assert.throws(() => bg(fromSubframe, "#18191d"), new RegExp(REFUSED_SENDER.slice(0, 20)));
  assert.throws(() => bg(fromElsewhere, "#18191d"));
  assert.throws(() => bg(fromMain, "rgb(0,0,0)"), /#rrggbb/);
  assert.deepEqual(applied, ["#e8e8eb"]);
  const retry = handlers.get("shell:server-retry")!;
  assert.deepEqual(await retry(fromMain), { ok: true });
  assert.throws(() => retry(fromSubframe));
  assert.equal(retries, 1);
});

test("W15-08: the server address handlers apply for the main frame only", async () => {
  const { ipc, handlers } = fakeIpcMain();
  const saved: unknown[] = [];
  setupShellHandlers(createTrustedIpc(ipc, () => "app://localhost"), {
    setWindowBackground: () => "#000000",
    retryServer: async () => ({ ok: true }),
    getServer: () => ({ url: "http://127.0.0.1:8801", source: "default", defaultUrl: "http://127.0.0.1:8801" }),
    testServer: async (url) => ({ ok: true, url: String(url) }),
    setServer: async (url) => {
      saved.push(url);
      return { ok: true, url: String(url), active: String(url), envWins: false };
    },
  });
  assert.deepEqual([...handlers.keys()].sort(), ["shell:server-get", "shell:server-retry", "shell:server-set", "shell:server-test", "shell:set-window-background"]);
  const connect = { url: "app://localhost/connect?reason=unreachable" };
  const fromConnect: SenderEventLike = { senderFrame: connect, sender: { mainFrame: connect } };
  const sub = { url: "app://localhost/frame" };
  const fromConnectSubframe: SenderEventLike = { senderFrame: sub, sender: { mainFrame: connect } };
  assert.deepEqual(handlers.get("shell:server-get")!(fromConnect), { url: "http://127.0.0.1:8801", source: "default", defaultUrl: "http://127.0.0.1:8801" });
  assert.deepEqual(await handlers.get("shell:server-test")!(fromConnect, "https://app.example.com"), { ok: true, url: "https://app.example.com" });
  assert.deepEqual(await handlers.get("shell:server-set")!(fromConnect, "https://app.example.com"), { ok: true, url: "https://app.example.com", active: "https://app.example.com", envWins: false });
  for (const ch of ["shell:server-get", "shell:server-set", "shell:server-test"]) {
    assert.throws(() => handlers.get(ch)!(fromConnectSubframe, "https://evil.example"), ch);
    assert.throws(() => handlers.get(ch)!(fromElsewhere, "https://evil.example"), ch);
  }
  assert.deepEqual(saved, ["https://app.example.com"]);
});
