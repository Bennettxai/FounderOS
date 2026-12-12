import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  DESKTOP_EVENT_CHANNELS,
  DESKTOP_INVOKE_CHANNELS,
  FOS_EVENT_CHANNELS,
  FOS_INVOKE_CHANNELS,
  FOS_SEND_CHANNELS,
  LOCAL_PTY_PREFIX,
  isRegisteredChannel,
} from "./registry";

// W01-SEC-05a: the window gets window.fos only, and the channels the preload
// can reach are exactly the registry. The live process is checked by the
// Electron smoke test (every registered handler, and nothing else).

const mainDir = path.resolve(__dirname, "..");
const preload = fs.readFileSync(path.resolve(mainDir, "../preload/index.ts"), "utf8");
const desktopPreload = fs.readFileSync(path.resolve(mainDir, "../preload/desktop.ts"), "utf8");

function sourcesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourcesUnder(p);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
  });
}

test("the preload exposes window.fos and nothing else (no window.electron)", () => {
  const exposed = [...preload.matchAll(/exposeInMainWorld\(\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(exposed, ["fos"]);
  assert.doesNotMatch(preload, /exposeInMainWorld\(\s*["']electron["']/);
});

test("the channels the preload invokes equal the registry", () => {
  const invoked = new Set([...preload.matchAll(/invoke\("([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...invoked].sort(), [...FOS_INVOKE_CHANNELS].sort());
  const sent = new Set([...preload.matchAll(/ipcRenderer\.send\("([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...sent].sort(), [...FOS_SEND_CHANNELS].sort());
  // The preload never calls ipcRenderer.invoke with a computed channel.
  assert.equal([...preload.matchAll(/ipcRenderer\.invoke\(/g)].length, 1);
});

test("the events the preload listens to equal the registry's event list", () => {
  const listened = new Set([...preload.matchAll(/ipcRenderer\.on\("([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...listened].sort(), [...FOS_EVENT_CHANNELS].sort());
});

test("W13-09: the desktop preload exposes window.electron.terminal only, over fos:local-pty:*", () => {
  const exposed = [...desktopPreload.matchAll(/exposeInMainWorld\(\s*"([^"]+)"\s*,\s*\{\s*([a-z]+)\s*\}/g)].map((m) => `${m[1]}.${m[2]}`);
  assert.deepEqual(exposed, ["electron.terminal"]);
  assert.equal([...desktopPreload.matchAll(/exposeInMainWorld\(/g)].length, 1);
  const invoked = new Set([...desktopPreload.matchAll(/invoke(?:<[^>]+>)?\("([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...invoked].sort(), [...DESKTOP_INVOKE_CHANNELS].sort());
  for (const c of invoked) assert.ok(c.startsWith(LOCAL_PTY_PREFIX), c);
  const listened = new Set([...desktopPreload.matchAll(/ipcRenderer\.on\("([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...listened].sort(), [...DESKTOP_EVENT_CHANNELS].sort());
  assert.doesNotMatch(desktopPreload, /ipcRenderer\.send\(/);
  // Every desktop channel is also a registered channel.
  for (const c of DESKTOP_INVOKE_CHANNELS) assert.equal(isRegisteredChannel(c), true, c);
  for (const c of DESKTOP_EVENT_CHANNELS) assert.ok((FOS_EVENT_CHANNELS as readonly string[]).includes(c), c);
});

test("no live code path registers upstream's bridge handlers", () => {
  const files = sourcesUnder(mainDir);
  const callers = (fn: string) =>
    files.filter((f) => new RegExp(`\\b${fn}\\(`).test(fs.readFileSync(f, "utf8").replace(new RegExp(`function ${fn}\\(`, "g"), "")));
  for (const fn of ["setupDatabaseHandlers", "setupTerminalHandlers", "setupAgentHandlers", "initializeMeetingRecorder", "setupPopupIPC", "registerVersionHandler"]) {
    assert.deepEqual(callers(fn).map((f) => path.relative(mainDir, f)), [], `${fn} is called`);
  }
  // Every handler goes through ipc/sender.ts: no ipcMain.handle/on in any
  // file under main. W01-SEC-15c deleted upstream's dead IPC modules, so
  // there is no exception left.
  for (const gone of ["ipc/database.ts", "agents/ipc.ts", "audio/meeting-recorder.ts"]) {
    assert.equal(fs.existsSync(path.join(mainDir, gone)), false, `${gone} is back`);
  }
  const direct = files
    .map((f) => path.relative(mainDir, f))
    .filter((rel) => /ipcMain\.(handle|on|handleOnce|once)\(/.test(fs.readFileSync(path.join(mainDir, rel), "utf8")));
  assert.deepEqual(direct, []);
});

test("isRegisteredChannel knows only the registry", () => {
  for (const c of FOS_INVOKE_CHANNELS) assert.equal(isRegisteredChannel(c), true);
  for (const c of ["db:query", "terminal:create", "shell:open-external", "shell:open-path", "agents:run", "engine:start", "popup:hide", "shortcuts:set", "app:get-path"]) {
    assert.equal(isRegisteredChannel(c), false, c);
  }
});
