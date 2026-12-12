import assert from "node:assert/strict";
import test from "node:test";
import {
  canopyUrl,
  canopyWindowOptions,
  desktopOrigin,
  desktopUrl,
  desktopWindowOptions,
  hardenWebview,
  isCanopyUrl,
  isDesktopUrl,
} from "./desktop-urls";

// W13-08: where the desktop and Canopy windows load and what they may stay on.

test("desktop origin and deep links", () => {
  assert.equal(desktopOrigin({}), "http://127.0.0.1:5273");
  assert.equal(desktopOrigin({ FOS_DESKTOP_PORT: "9296" }), "http://127.0.0.1:9296");
  assert.equal(desktopOrigin({ FOS_DESKTOP_PORT: "nope" }), "http://127.0.0.1:5273");
  const o = "http://127.0.0.1:5273";
  assert.equal(desktopUrl(o), `${o}/window`);
  assert.equal(desktopUrl(o, "terminal"), `${o}/window?open=terminal`);
  assert.equal(desktopUrl(o, "notes", "n-1"), `${o}/window?open=notes&app=n-1`);
  assert.equal(desktopUrl(o, "../../api", "<x>"), `${o}/window`, "not simple ids: left out");
  assert.equal(isDesktopUrl(o, `${o}/window?open=x`), true);
  assert.equal(isDesktopUrl(o, "http://127.0.0.1:52731/window"), false);
  assert.equal(isDesktopUrl(o, "https://example.com/"), false);
});

test("canopy url and lock", () => {
  const api = "http://127.0.0.1:8801";
  const ws = "6f1c2c4e-1d2b-4b7a-9a8e-0c1d2e3f4a5b";
  assert.equal(canopyUrl(api, ws), `${api}/canopy/?ws=${ws}`);
  assert.throws(() => canopyUrl(api, "not-a-uuid"));
  assert.equal(isCanopyUrl(api, `${api}/canopy/sessions/1`), true);
  assert.equal(isCanopyUrl(api, `${api}/canopy`), true);
  assert.equal(isCanopyUrl(api, `${api}/`), false, "the web app is not Canopy's window");
  assert.equal(isCanopyUrl(api, `${api}/canopyx`), false);
  assert.equal(isCanopyUrl(api, "http://127.0.0.1:9190/canopy/"), false, "never the sidecar directly");
});

test("window options: sandboxed, isolated, no Node; only the desktop has a preload and <webview>", () => {
  const d = desktopWindowOptions("/x/desktop.js").webPreferences;
  const c = canopyWindowOptions().webPreferences as Record<string, unknown>;
  for (const p of [d as Record<string, unknown>, c]) {
    assert.equal(p.sandbox, true);
    assert.equal(p.contextIsolation, true);
    assert.equal(p.nodeIntegration, false);
    assert.equal(p.nodeIntegrationInSubFrames, false);
    assert.equal(p.webSecurity, true);
  }
  assert.equal(d.preload, "/x/desktop.js");
  assert.equal(d.webviewTag, true);
  assert.equal("preload" in c, false);
  assert.equal(c.webviewTag, false);
});

test("a desktop <webview> attaches hardened, and only on https", () => {
  const prefs: Record<string, unknown> = { preload: "/evil.js", nodeIntegration: true, contextIsolation: false, sandbox: false };
  assert.equal(hardenWebview(prefs, { src: "https://example.com/" }), true);
  assert.deepEqual(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true });
  assert.equal(hardenWebview({}, { src: "http://127.0.0.1:8801/api/v1/fos/home" }), false);
  assert.equal(hardenWebview({}, { src: "file:///etc/passwd" }), false);
});
