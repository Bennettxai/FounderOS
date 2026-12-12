import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  FOUNDEROS_DEFAULT_PORTS,
  LOCAL_BROWSER_PARTITION,
  clearLocalBrowserData,
  decideDownload,
  decideWindowOpen,
  founderOSTargets,
  guardLocalBrowserContents,
  installLocalBrowserSession,
  isAllowedSubframeUrl,
  isAllowedTopLevelUrl,
  isLoopbackHostname,
  localBrowserWebPreferences,
  navigateLocalBrowser,
  redactUrl,
  shouldCancelRequest,
  withoutOperatorHeader,
  type DownloadItemLike,
  type LocalBrowserEvent,
  type LocalBrowserSessionLike,
} from "./browser-local";

// S-E-01 (S §6, THREAT-MODEL.md §8 E1 to E3): the local browser view's
// partition, preferences and deny-by-default handlers, and the request,
// navigation, window.open and download rules, on fakes. The live process is
// desktop/tests/electron/s22-browser-local.spec.ts.

test("the partition is its own persistent one, never the app's session", () => {
  assert.equal(LOCAL_BROWSER_PARTITION, "persist:fos-local-browser");
  assert.equal(localBrowserWebPreferences().partition, LOCAL_BROWSER_PARTITION);
});

test("preferences: sandbox, context isolation, no Node, no preload, web security on", () => {
  const p = localBrowserWebPreferences();
  assert.deepEqual(
    {
      sandbox: p.sandbox,
      contextIsolation: p.contextIsolation,
      nodeIntegration: p.nodeIntegration,
      nodeIntegrationInWorker: p.nodeIntegrationInWorker,
      nodeIntegrationInSubFrames: p.nodeIntegrationInSubFrames,
      webSecurity: p.webSecurity,
      allowRunningInsecureContent: p.allowRunningInsecureContent,
      webviewTag: p.webviewTag,
      experimentalFeatures: p.experimentalFeatures,
    },
    {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      experimentalFeatures: false,
    },
  );
  assert.equal("preload" in p, false, "no preload key at all");
  // A fresh object each call: loosening one can't loosen the next view.
  (p as { sandbox: boolean }).sandbox = false;
  assert.equal(localBrowserWebPreferences().sandbox, true);
});

test("the Electron glue never passes a preload and never uses the default session", () => {
  const glue = fs.readFileSync(path.join(__dirname, "browser-local-main.ts"), "utf8");
  assert.doesNotMatch(glue, /preload\s*:/);
  assert.doesNotMatch(glue, /defaultSession/);
  assert.match(glue, /webPreferences: localBrowserWebPreferences\(\)/);
});

test("top-level navigation: http: and https: only", () => {
  for (const ok of ["https://example.com/", "http://example.com/a?b=c", "http://127.0.0.1:3000/"]) assert.equal(isAllowedTopLevelUrl(ok), true, ok);
  for (const bad of [
    "file:///etc/hosts",
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "blob:https://example.com/1",
    "app://localhost/",
    "about:blank",
    "vscode://file/x",
    "zoommtg://zoom.us/join",
    "ftp://example.com/",
    " https://example.com/",
    "https://example.com/\n",
    "",
    42,
    null,
  ]) {
    assert.equal(isAllowedTopLevelUrl(bad), false, String(bad));
  }
  assert.equal(isAllowedTopLevelUrl("https://e.com/" + "a".repeat(9000)), false, "over 8 KB");
});

test("subframes may also be about:, data: and blob:, never file:, javascript: or a custom scheme", () => {
  for (const ok of ["https://x.com/", "about:blank", "about:srcdoc", "data:text/html,x", "blob:https://x.com/1"]) assert.equal(isAllowedSubframeUrl(ok), true, ok);
  for (const bad of ["file:///etc/passwd", "javascript:void(0)", "app://localhost/", "ms-settings:privacy", "chrome://settings"]) assert.equal(isAllowedSubframeUrl(bad), false, bad);
});

test("loopback hosts, in every spelling the parser leaves", () => {
  for (const h of ["localhost", "LOCALHOST", "app.localhost", "127.0.0.1", "127.5.6.7", "[::1]", "::1", "0.0.0.0", "[::]", "localhost."]) assert.equal(isLoopbackHostname(h), true, h);
  // What the WHATWG parser turns tricky spellings into.
  for (const raw of ["http://2130706433:8801/", "http://0x7f000001:8801/", "http://[::ffff:127.0.0.1]:8801/", "http://127.1:8801/"]) {
    assert.equal(isLoopbackHostname(new URL(raw).hostname), true, raw);
  }
  for (const h of ["example.com", "10.0.0.1", "192.168.1.5", "[::ffff:c0a8:105]", "localhost.example.com"]) assert.equal(isLoopbackHostname(h), false, h);
});

test("founderOSTargets: origins with their socket twins, and loopback ports", () => {
  const t = founderOSTargets(["http://127.0.0.1:9100/", "https://fos.example.com/", "http://127.0.0.1:9200/x", "not a url", null, undefined, ""], [9300]);
  assert.ok(t.origins.includes("http://127.0.0.1:9100"));
  assert.ok(t.origins.includes("ws://127.0.0.1:9100"));
  assert.ok(t.origins.includes("https://fos.example.com"));
  assert.ok(t.origins.includes("wss://fos.example.com"));
  for (const p of [9100, 9200, 9300, ...FOUNDEROS_DEFAULT_PORTS]) assert.ok(t.ports.includes(p), String(p));
  assert.equal(t.ports.includes(443), false, "a remote server's port isn't a loopback port");
});

test("E2: requests to the API, the web origin and FounderOS ports are cancelled; the rest of the web isn't", () => {
  const t = founderOSTargets(["http://127.0.0.1:9100", "http://127.0.0.1:9200", "https://fos.example.com"]);
  for (const url of [
    "http://127.0.0.1:9100/api/v1/fos/local/operator",
    "http://127.0.0.1:9100/api/terminal/ws",
    "ws://127.0.0.1:9100/api/v1/fos/canvas/ws",
    "http://localhost:9100/api/v1/fos/threads",
    "http://[::1]:9100/",
    "http://0.0.0.0:9100/",
    "http://2130706433:9100/",
    "http://127.0.0.1:9200/",
    "https://fos.example.com/api/v1/fos/threads",
    "wss://fos.example.com/x",
    "http://127.0.0.1:8801/health",
    "http://localhost:4200/api/health",
    "http://127.0.0.1:25432/",
    "file:///etc/hosts",
    "app://localhost/index.html",
    "chrome://settings",
    "not a url",
  ]) {
    assert.equal(shouldCancelRequest(url, t), true, url);
  }
  for (const url of [
    "https://example.com/",
    "http://127.0.0.1:3000/",
    "http://localhost:5173/src/main.ts",
    "https://fos.example.com.evil.test/",
    "http://fos.example.com/",
    "data:image/png;base64,AAAA",
    "blob:https://example.com/1",
  ]) {
    assert.equal(shouldCancelRequest(url, t), false, url);
  }
});

test("the operator header never leaves the local browser", () => {
  assert.deepEqual(withoutOperatorHeader({ Accept: "*/*", "X-FOS-Operator": "s", "x-fos-operator": "t" }), { Accept: "*/*" });
});

test("window.open: http(s) in the same view, everything else to openExternalSafely, junk refused", () => {
  assert.deepEqual(decideWindowOpen("https://example.com/x"), { action: "same-view", url: "https://example.com/x" });
  assert.deepEqual(decideWindowOpen("mailto:a@b.c"), { action: "outside", url: "mailto:a@b.c" });
  assert.deepEqual(decideWindowOpen("file:///etc/hosts"), { action: "outside", url: "file:///etc/hosts" });
  assert.deepEqual(decideWindowOpen("https://x.com/\u0000"), { action: "refuse" });
  assert.deepEqual(decideWindowOpen(undefined), { action: "refuse" });
});

test("downloads: only through the dialog of a visible window; otherwise cancelled", () => {
  assert.equal(decideDownload({ hostVisible: true, hidden: false }), "ask");
  assert.equal(decideDownload({ hostVisible: false, hidden: false }), "cancel");
  assert.equal(decideDownload({ hostVisible: true, hidden: true }), "cancel");
});

test("redactUrl keeps no query or fragment", () => {
  assert.equal(redactUrl("https://x.com/a/b?token=1#frag"), "https://x.com/a/b");
  assert.equal(redactUrl("javascript:alert(document.cookie)"), "javascript:");
  assert.equal(redactUrl("nope"), "");
});

// A fake session that records what the installer registered.
function fakeSession() {
  const h: Record<string, unknown> = {};
  const ses: LocalBrowserSessionLike & { h: typeof h } = {
    h,
    setPermissionRequestHandler: (f) => void (h.request = f),
    setPermissionCheckHandler: (f) => void (h.check = f),
    setDevicePermissionHandler: (f) => void (h.device = f),
    setDisplayMediaRequestHandler: (f) => void (h.display = f),
    webRequest: {
      onBeforeRequest: (f) => void (h.before = f),
      onBeforeSendHeaders: (f) => void (h.headers = f),
    },
    on: (_e, f) => void (h.download = f),
  };
  return ses;
}

test("E1: every permission request, check, device and display-media ask is denied", () => {
  const ses = fakeSession();
  const events: LocalBrowserEvent[] = [];
  installLocalBrowserSession(ses, { targets: () => founderOSTargets([]), hostVisible: () => true, hidden: () => false, record: (e) => events.push(e) });
  for (const permission of ["notifications", "geolocation", "media", "clipboard-read", "clipboard-sanitized-write", "fullscreen", "openExternal", "midi", "hid", "serial", "usb", "pointerLock", "display-capture", "unknown-future"]) {
    let granted: boolean | undefined;
    (ses.h.request as (wc: unknown, p: string, cb: (g: boolean) => void) => void)({}, permission, (g) => (granted = g));
    assert.equal(granted, false, permission);
    assert.equal((ses.h.check as (wc: unknown, p: string) => boolean)({}, permission), false, permission);
  }
  assert.equal((ses.h.device as (d: unknown) => boolean)({ deviceType: "usb" }), false);
  let streams: unknown = "unset";
  (ses.h.display as (r: unknown, cb: (s: unknown) => void) => void)({}, (s) => (streams = s));
  assert.equal(streams, null);
  assert.ok(events.some((e) => e.kind === "permission-denied" && e.detail === "notifications"));
});

test("the installer runs once per session", () => {
  const ses = fakeSession();
  let n = 0;
  const counting = { ...ses, setPermissionRequestHandler: () => void n++ } as LocalBrowserSessionLike;
  const policy = { targets: () => founderOSTargets([]), hostVisible: () => true, hidden: () => false };
  installLocalBrowserSession(counting, policy);
  installLocalBrowserSession(counting, policy);
  assert.equal(n, 1);
});

test("E2 and E3 through the installed handlers", () => {
  const ses = fakeSession();
  const events: LocalBrowserEvent[] = [];
  let visible = false;
  installLocalBrowserSession(ses, { targets: () => founderOSTargets(["http://127.0.0.1:9100"]), hostVisible: () => visible, hidden: () => false, record: (e) => events.push(e) });
  const before = ses.h.before as (d: { url: string }, cb: (r: { cancel?: boolean }) => void) => void;
  let r: { cancel?: boolean } = {};
  before({ url: "http://127.0.0.1:9100/api/v1/fos/local/operator?secret=1" }, (x) => (r = x));
  assert.equal(r.cancel, true);
  assert.ok(events.some((e) => e.kind === "request-cancelled" && e.detail === "http://127.0.0.1:9100/api/v1/fos/local/operator"), "redacted");
  before({ url: "https://example.com/" }, (x) => (r = x));
  assert.equal(r.cancel, undefined);
  const headers = ses.h.headers as (d: { url: string; requestHeaders: Record<string, string> }, cb: (r: { requestHeaders?: Record<string, string> }) => void) => void;
  let sent: Record<string, string> | undefined;
  headers({ url: "https://example.com/", requestHeaders: { "X-FOS-Operator": "x", Accept: "a" } }, (x) => (sent = x.requestHeaders));
  assert.deepEqual(sent, { Accept: "a" });

  // Downloads: never a save path from main; cancelled with no visible window.
  const download = ses.h.download as (e: { preventDefault(): void }, item: DownloadItemLike, wc: unknown) => void;
  const item = () => {
    const seen = { prevented: false, dialog: null as unknown, cancelled: false };
    const it: DownloadItemLike & { setSavePath?: unknown } = {
      getURL: () => "https://example.com/f.zip",
      getFilename: () => "f.zip",
      cancel: () => void (seen.cancelled = true),
      setSaveDialogOptions: (o) => void (seen.dialog = o),
    };
    return { it, seen };
  };
  const hiddenDl = item();
  download({ preventDefault: () => void (hiddenDl.seen.prevented = true) }, hiddenDl.it, {});
  assert.equal(hiddenDl.seen.prevented, true);
  assert.equal(hiddenDl.seen.dialog, null);
  visible = true;
  const shownDl = item();
  download({ preventDefault: () => void (shownDl.seen.prevented = true) }, shownDl.it, {});
  assert.equal(shownDl.seen.prevented, false);
  assert.deepEqual(shownDl.seen.dialog, { title: "Save download", defaultPath: "f.zip" });
});

test("E3 through the contents guard: navigation, redirects, frames, window.open, webviews", () => {
  const h: Record<string, (...a: unknown[]) => unknown> = {};
  const loaded: string[] = [];
  const outside: string[] = [];
  const contents = {
    setWindowOpenHandler: (f: (d: { url: string }) => { action: "deny" }) => void (h.open = f as never),
    loadURL: async (u: string) => void loaded.push(u),
    on: (e: string, f: (...a: unknown[]) => void) => void (h[e] = f),
  };
  guardLocalBrowserContents(contents as never, { openOutside: (u) => outside.push(u) });

  const nav = (event: string, url: string) => {
    let prevented = false;
    h[event]!({ preventDefault: () => (prevented = true) }, url);
    return prevented;
  };
  for (const event of ["will-navigate", "will-redirect"]) {
    assert.equal(nav(event, "https://example.com/"), false, event);
    for (const bad of ["file:///etc/hosts", "javascript:alert(1)", "data:text/html,x", "fosx://open"]) assert.equal(nav(event, bad), true, `${event} ${bad}`);
  }
  const frame = (url: string, isMainFrame: boolean) => {
    let prevented = false;
    h["will-frame-navigate"]!({ preventDefault: () => (prevented = true), url, isMainFrame });
    return prevented;
  };
  assert.equal(frame("about:srcdoc", false), false);
  assert.equal(frame("about:srcdoc", true), true);
  assert.equal(frame("file:///etc/hosts", false), true);
  assert.equal(frame("zoommtg://x", false), true);

  assert.deepEqual(h.open!({ url: "https://example.com/popup" }), { action: "deny" });
  assert.deepEqual(h.open!({ url: "mailto:a@b.c" }), { action: "deny" });
  assert.deepEqual(h.open!({ url: "https://x.com/\u0007" }), { action: "deny" });
  assert.deepEqual(loaded, ["https://example.com/popup"], "http(s) popups load in the same view");
  assert.deepEqual(outside, ["mailto:a@b.c"], "everything else goes to openExternalSafely");

  let webview = false;
  h["will-attach-webview"]!({ preventDefault: () => (webview = true) });
  assert.equal(webview, true);
});

test("the address bar loads only http: and https:", () => {
  const loaded: string[] = [];
  const contents = { loadURL: async (u: string) => void loaded.push(u) };
  assert.equal(navigateLocalBrowser(contents, "https://example.com/"), true);
  for (const bad of ["file:///etc/hosts", "javascript:alert(1)", "data:text/html,x", "fosx://x", "app://localhost/"]) assert.equal(navigateLocalBrowser(contents, bad), false, bad);
  assert.deepEqual(loaded, ["https://example.com/"]);
});

test("clearing the local browser's data clears cookies, storage, cache, auth and host caches, then flushes", async () => {
  const calls: string[] = [];
  await clearLocalBrowserData({
    clearStorageData: async () => void calls.push("storage"),
    clearCache: async () => void calls.push("cache"),
    clearAuthCache: async () => void calls.push("auth"),
    clearHostResolverCache: async () => void calls.push("hosts"),
    cookies: { flushStore: async () => void calls.push("flush") },
  });
  assert.deepEqual(calls, ["storage", "cache", "auth", "hosts", "flush"]);
});
