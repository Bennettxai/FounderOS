import assert from "node:assert/strict";
import test from "node:test";
import { ALLOWED_PERMISSIONS, installPermissionHandlers, permissionAllowed } from "./permissions";
import { urlOrigin } from "./web-target";

// W01-SEC-05d: deny by default; clipboard writes and fullscreen for the web app only.

const APP = "http://127.0.0.1:5300";

test("only clipboard-sanitized-write and fullscreen are ever allowed", () => {
  assert.deepEqual([...ALLOWED_PERMISSIONS].sort(), ["clipboard-sanitized-write", "fullscreen"]);
  assert.equal(permissionAllowed("clipboard-sanitized-write", APP, APP), true);
  assert.equal(permissionAllowed("fullscreen", APP, APP), true);
  for (const p of ["media", "geolocation", "notifications", "midi", "midiSysex", "pointerLock", "openExternal", "clipboard-read", "display-capture", "hid", "serial", "usb", "idle-detection", "window-management", "unknown"]) {
    assert.equal(permissionAllowed(p, APP, APP), false, p);
  }
});

test("a page that isn't the web app gets nothing, not even the two", () => {
  assert.equal(permissionAllowed("fullscreen", "https://evil.example", APP), false);
  assert.equal(permissionAllowed("clipboard-sanitized-write", "", APP), false);
});

test("the handlers installed on the session follow the rule", () => {
  let request: ((wc: { getURL(): string }, p: string, cb: (g: boolean) => void) => void) | null = null;
  let check: ((wc: { getURL(): string } | null, p: string) => boolean) | null = null;
  installPermissionHandlers(
    { setPermissionRequestHandler: (h) => (request = h), setPermissionCheckHandler: (h) => (check = h) },
    () => APP,
    urlOrigin,
  );
  const wc = { getURL: () => `${APP}/settings/people` };
  const answers: boolean[] = [];
  request!(wc, "media", (g) => answers.push(g));
  request!(wc, "geolocation", (g) => answers.push(g));
  request!(wc, "clipboard-sanitized-write", (g) => answers.push(g));
  assert.deepEqual(answers, [false, false, true]);
  assert.equal(check!(wc, "notifications"), false);
  assert.equal(check!(wc, "fullscreen"), true);
  assert.equal(check!(null, "fullscreen"), false);
});
