import assert from "node:assert/strict";
import test from "node:test";
import { FOS_INVOKE_CHANNELS, type FosInvokeChannel } from "./registry";
import { REFUSED_SENDER, createTrustedIpc, isTrustedSender, type SenderEventLike } from "./sender";

// W01-SEC-05e: every handler refuses anything but the main frame of the web
// app's origin, before the handler runs.

const ORIGIN = "http://127.0.0.1:5300";

function event(url: string | null, opts: { subframe?: boolean } = {}): SenderEventLike {
  const mainFrame = { url: url ?? "" };
  const frame = opts.subframe ? { url: url ?? "" } : mainFrame;
  return { senderFrame: url === null ? null : frame, sender: { mainFrame } };
}

function fakeIpc() {
  const handlers = new Map<string, (e: SenderEventLike, ...a: unknown[]) => unknown>();
  const listeners = new Map<string, (e: SenderEventLike, ...a: unknown[]) => void>();
  return {
    handlers,
    listeners,
    handle: (c: string, l: (e: SenderEventLike, ...a: unknown[]) => unknown) => void handlers.set(c, l),
    on: (c: string, l: (e: SenderEventLike, ...a: unknown[]) => void) => void listeners.set(c, l),
  };
}

test("isTrustedSender: main frame on the web app's origin only", () => {
  assert.equal(isTrustedSender(event(`${ORIGIN}/studio`), ORIGIN), true);
  assert.equal(isTrustedSender(event(`${ORIGIN}/`, { subframe: true }), ORIGIN), false, "subframe");
  assert.equal(isTrustedSender(event("http://127.0.0.1:53001/"), ORIGIN), false, "port prefix");
  assert.equal(isTrustedSender(event("http://localhost:5300/"), ORIGIN), false, "other host");
  assert.equal(isTrustedSender(event("https://evil.example/"), ORIGIN), false, "other site");
  assert.equal(isTrustedSender(event("about:blank"), ORIGIN), false, "about:blank");
  assert.equal(isTrustedSender(event(null), ORIGIN), false, "frame gone");
  assert.equal(isTrustedSender(event("app://localhost/"), "app://localhost"), true, "packaged app://");
  assert.equal(isTrustedSender(event("app://evil/"), "app://localhost"), false);
});

test("every registered handler refuses a subframe, another origin and a gone frame, without running", async () => {
  const ipc = fakeIpc();
  const trusted = createTrustedIpc(ipc, () => ORIGIN);
  const ran: string[] = [];
  for (const c of FOS_INVOKE_CHANNELS) trusted.handle(c as FosInvokeChannel, () => void ran.push(c));
  assert.deepEqual([...ipc.handlers.keys()].sort(), [...FOS_INVOKE_CHANNELS].sort());
  for (const [channel, handler] of ipc.handlers) {
    for (const bad of [event(`${ORIGIN}/`, { subframe: true }), event("https://evil.example/"), event(null)]) {
      await assert.rejects(async () => handler(bad), new RegExp(REFUSED_SENDER.replace(/[.]/g, "\\.")), channel);
    }
  }
  assert.deepEqual(ran, []);
  // ...and runs for the window itself.
  for (const handler of ipc.handlers.values()) await handler(event(`${ORIGIN}/compute`));
  assert.equal(ran.length, FOS_INVOKE_CHANNELS.length);
});

test("the trusted origin is read on every call, so it follows the web target", async () => {
  const ipc = fakeIpc();
  let origin = ORIGIN;
  createTrustedIpc(ipc, () => origin).handle("worker:status", () => "ok");
  const handler = ipc.handlers.get("worker:status")!;
  assert.equal(await handler(event(`${ORIGIN}/`)), "ok");
  origin = "app://localhost";
  await assert.rejects(async () => handler(event(`${ORIGIN}/`)));
  assert.equal(await handler(event("app://localhost/")), "ok");
});

test("a channel outside the registry can't be registered", () => {
  const trusted = createTrustedIpc(fakeIpc(), () => ORIGIN);
  assert.throws(() => trusted.handle("db:query" as FosInvokeChannel, () => null), /not in ipc\/registry\.ts/);
});

// CR17 under D9 (W02-19): packaged, the trusted origin is the server's own,
// from webAppOrigin(); while the window shows the /connect fallback it is
// app://localhost, and only then.
test("D9: the server's origin is trusted, app:// only while /connect is up", async () => {
  const { resolveWebTarget, webAppOrigin, APP_PROTOCOL_ORIGIN } = await import("../web-target");
  const target = resolveWebTarget({ isPackaged: true, packagedRendererRoot: "/r", env: { FOUNDEROS_API_URL: "http://127.0.0.1:8801" } });
  const server = webAppOrigin(target);
  assert.equal(server, "http://127.0.0.1:8801");
  let showingConnect = false;
  const current = () => (showingConnect ? APP_PROTOCOL_ORIGIN : server);
  const ipc = fakeIpc();
  createTrustedIpc(ipc, current).handle("shell:server-retry", () => "retried");
  const retry = ipc.handlers.get("shell:server-retry")!;
  assert.equal(await retry(event("http://127.0.0.1:8801/settings")), "retried");
  await assert.rejects(async () => retry(event("http://127.0.0.1:88011/")), /Refused/);
  await assert.rejects(async () => retry(event("app://localhost/connect")), /Refused/, "app:// isn't trusted while the server's page is up");
  showingConnect = true;
  assert.equal(await retry(event("app://localhost/connect?reason=unreachable")), "retried");
  await assert.rejects(async () => retry(event("http://127.0.0.1:8801/")), /Refused/);
  await assert.rejects(async () => retry(event("app://localhost/connect", { subframe: true })), /Refused/);
});

test("W13's one allowance: the desktop window's main frame, for fos:local-pty:* only", async () => {
  const DESKTOP = "http://127.0.0.1:5273";
  const desktopContents = { mainFrame: { url: `${DESKTOP}/window` } };
  const desktop = { origin: () => DESKTOP, isDesktopContents: (s: unknown) => s === desktopContents };
  const ipc = fakeIpc();
  const trusted = createTrustedIpc(ipc, () => ORIGIN, desktop);
  for (const c of FOS_INVOKE_CHANNELS) trusted.handle(c as FosInvokeChannel, () => "ran");
  const fromDesktop: SenderEventLike = { senderFrame: desktopContents.mainFrame, sender: desktopContents };
  // A <webview> guest (other contents) on the desktop origin, and a subframe of the desktop window.
  const guest = { mainFrame: { url: `${DESKTOP}/window` } };
  const fromGuest: SenderEventLike = { senderFrame: guest.mainFrame, sender: guest };
  const fromSubframe: SenderEventLike = { senderFrame: { url: `${DESKTOP}/window` }, sender: desktopContents };
  for (const [channel, handler] of ipc.handlers) {
    if (channel.startsWith("fos:local-pty:")) {
      assert.equal(await handler(fromDesktop), "ran", channel);
    } else {
      await assert.rejects(async () => handler(fromDesktop), /did not come from the FounderOS window/, channel);
    }
    await assert.rejects(async () => handler(fromGuest), /did not come from the FounderOS window/, channel);
    await assert.rejects(async () => handler(fromSubframe), /did not come from the FounderOS window/, channel);
  }
});
