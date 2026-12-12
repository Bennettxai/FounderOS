import assert from "node:assert/strict";
import test from "node:test";
import { mainWindowOptions, popupWindowOptions } from "./window-options";

// W01-SEC-05b (both windows' preferences) and W02-08 (the macOS chrome).
// window.ts builds its BrowserWindows from these.

const SECURE = {
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
};

const main = mainWindowOptions({ platform: "darwin", preload: "/x/preload/index.js", additionalArguments: ["--fos-api-url=http://127.0.0.1:8801"] });
const popup = popupWindowOptions({ platform: "darwin", preload: "/x/preload/index.js", width: 420, height: 500, x: 0, y: 80, additionalArguments: ["--fos-api-url=http://127.0.0.1:8801"] });

test("the main window and the Quick Chat popup are sandboxed, with no <webview> and no Node", () => {
  for (const [name, opts] of [["main", main], ["popup", popup]] as const) {
    assert.deepEqual({ ...opts.webPreferences, preload: undefined, additionalArguments: undefined }, { ...SECURE, preload: undefined, additionalArguments: undefined }, name);
    assert.equal(opts.webPreferences.preload, "/x/preload/index.js", name);
    assert.deepEqual(opts.webPreferences.additionalArguments, ["--fos-api-url=http://127.0.0.1:8801"], name);
  }
});

test("macOS chrome: hidden inset title bar, traffic lights at {18, 21} on the top bar's centre line", () => {
  assert.equal(main.titleBarStyle, "hiddenInset");
  assert.deepEqual(main.trafficLightPosition, { x: 18, y: 21 });
  const linux = mainWindowOptions({ platform: "linux", preload: "/p", linuxIcon: "/i.png" });
  assert.equal(linux.titleBarStyle, "default");
  assert.equal("trafficLightPosition" in linux, false);
  assert.equal(linux.icon, "/i.png");
});

test("the window opens hidden and is shown on ready-to-show", () => {
  assert.equal(main.show, false);
  assert.equal(popup.show, false);
});

// W02-16: the minimum window.
test("the main window is at least 1024 x 700", () => {
  assert.equal(main.minWidth, 1024);
  assert.equal(main.minHeight, 700);
});

// W02-18: no fixed near-black that matches no ground.
test("the creation colour is the one given, never #0a0a0a", () => {
  assert.equal(main.backgroundColor, "#18191d");
  assert.equal(mainWindowOptions({ platform: "darwin", preload: "/p", backgroundColor: "#e8e8eb" }).backgroundColor, "#e8e8eb");
});
