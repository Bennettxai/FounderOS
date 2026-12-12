import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, promises as fs, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as local from "./local";

const TOKEN = "fosw_0123456789abcdef0123456789abcdef_c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0";

function setup(opts: { bootstrapCode?: number; printOut?: string; watcher?: boolean } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "fos-worker-local-"));
  const paths = local.pathsFor(path.join(root, "home"), {
    FOS_WORKER_HOME: path.join(root, "support & <x>"),
    FOS_LAUNCH_AGENTS_DIR: path.join(root, "agents"),
    FOS_WORKER_STATE: path.join(root, "state"),
  });
  const src = path.join(root, "fos-watcher-src");
  if (opts.watcher !== false) writeFileSync(src, "#!/bin/sh\nexit 0\n");
  const calls: string[][] = [];
  const deps: local.Deps = {
    paths,
    uid: 501,
    launchctl: "/bin/launchctl",
    watcherSource: opts.watcher === false ? null : src,
    agentPath: "/Users/x/.local/bin:/opt/homebrew/bin:/usr/bin:/bin",
    exec: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[0] === "bootstrap") return { code: opts.bootstrapCode ?? 0, stdout: "", stderr: opts.bootstrapCode ? `Bootstrap failed: 5: I/O error ${TOKEN}` : "" };
      if (args[0] === "print") return opts.printOut ? { code: 0, stdout: opts.printOut, stderr: "" } : { code: 113, stdout: "", stderr: "not found" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  return { root, paths, deps, calls };
}

test("validateInstall takes only a machine token and a plain http(s) URL", () => {
  assert.deepEqual(local.validateInstall({ token: TOKEN, apiUrl: "http://127.0.0.1:8801/" }), { token: TOKEN, apiUrl: "http://127.0.0.1:8801" });
  for (const bad of [{ token: "nope", apiUrl: "http://x" }, { token: TOKEN, apiUrl: "file:///etc" }, { token: TOKEN, apiUrl: "http://u:p@x" },
    { token: TOKEN, apiUrl: "not a url" }, { token: `${TOKEN}\n`, apiUrl: "http://x?y=1" }, null]) {
    assert.throws(() => local.validateInstall(bad));
  }
});

test("the LaunchAgent plist is escaped and restarts only on a crash", () => {
  const { paths } = setup();
  const xml = local.plistXml(paths, "/opt/homebrew/bin:/usr/bin");
  assert.match(xml, /<key>Label<\/key><string>com\.founderos\.watcher<\/string>/);
  assert.match(xml, /support &amp; &lt;x&gt;\/bin\/fos-watcher<\/string><string>--config<\/string>/);
  assert.ok(!xml.includes("support & <x>"));
  assert.match(xml, /<key>KeepAlive<\/key><dict><key>SuccessfulExit<\/key><false\/><\/dict>/);
  assert.match(xml, /<key>PATH<\/key><string>\/opt\/homebrew\/bin:\/usr\/bin<\/string>/);
  assert.match(xml, /<string>--state<\/string>/);
});

test("installLocal writes a 0600 worker.json, the watcher and the plist, then bootstraps gui/<uid>", async () => {
  const { paths, deps, calls } = setup();
  const r = await local.installLocal({ token: TOKEN, apiUrl: "http://127.0.0.1:8801" }, deps);
  assert.equal(r.tokenHint, `ending ${TOKEN.slice(-4)}`);
  assert.ok(!JSON.stringify(r).includes(TOKEN), "the token came back to the renderer");
  assert.equal(statSync(paths.configPath).mode & 0o777, 0o600);
  assert.equal(statSync(paths.supportDir).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(await fs.readFile(paths.configPath, "utf8")), { api_url: "http://127.0.0.1:8801", token: TOKEN });
  assert.equal(statSync(paths.watcherPath).mode & 0o111, 0o111);
  assert.ok((await fs.readFile(paths.plistPath, "utf8")).includes("com.founderos.watcher"));
  assert.deepEqual(calls, [
    ["/bin/launchctl", "bootout", "gui/501/com.founderos.watcher"],
    ["/bin/launchctl", "bootstrap", "gui/501", paths.plistPath],
  ]);
});

test("a failed bootstrap says why without the token", async () => {
  const { deps } = setup({ bootstrapCode: 5 });
  await assert.rejects(local.installLocal({ token: TOKEN, apiUrl: "http://127.0.0.1:8801" }, deps), (e: Error) => {
    assert.match(e.message, /launchctl couldn't start the watcher: Bootstrap failed/);
    assert.ok(!e.message.includes(TOKEN));
    return true;
  });
});

test("installLocal without a watcher program refuses before writing the token", async () => {
  const { paths, deps } = setup({ watcher: false });
  await assert.rejects(local.installLocal({ token: TOKEN, apiUrl: "http://127.0.0.1:8801" }, deps), /watcher program isn't in this build/);
  await assert.rejects(fs.stat(paths.configPath));
});

test("status reads launchctl and shows only a token hint; uninstall removes the token and the agent", async () => {
  const { paths, deps, calls } = setup({ printOut: "gui/501/com.founderos.watcher = {\n\tstate = running\n\tpid = 4242\n}\n" });
  await local.installLocal({ token: TOKEN, apiUrl: "http://127.0.0.1:8801" }, deps);
  await fs.writeFile(paths.logPath, `beating\nheartbeat refused for ${TOKEN}\n`);
  const s = await local.status(deps);
  assert.deepEqual({ ...s, lastLog: null }, {
    supported: true, installed: true, loaded: true, running: true, pid: 4242, apiUrl: "http://127.0.0.1:8801",
    tokenHint: `ending ${TOKEN.slice(-4)}`, watcherPresent: true, lastLog: null,
  });
  assert.equal(s.lastLog, "heartbeat refused for fosw_…");
  const u = await local.uninstall(deps);
  assert.deepEqual(u.removed.sort(), [paths.configPath, paths.plistPath].sort());
  assert.deepEqual(calls.at(-1), ["/bin/launchctl", "bootout", "gui/501/com.founderos.watcher"]);
  await assert.rejects(fs.stat(paths.configPath));
  const after = await local.status({ ...deps, exec: async () => ({ code: 113, stdout: "", stderr: "" }) });
  assert.equal(after.installed, false);
  assert.equal(after.loaded, false);
});

function fakeApi(opts: { profileStatus?: number; machineStatus?: number } = {}) {
  const seen: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>;
    seen.push({ url: String(url), headers, body: JSON.parse(String(init?.body)) });
    if (String(url).endsWith("/api/v1/fos/compute/machines")) {
      if (opts.machineStatus && opts.machineStatus !== 201) {
        return new Response(JSON.stringify({ error: { code: "machine_limit", message: "This workspace already has 20 Macs." } }), { status: opts.machineStatus });
      }
      return new Response(JSON.stringify({ computer: { id: "c0ffee00-0000-4000-8000-000000000001" }, token: TOKEN, install: { api_url: "http://10.0.0.5:8801" } }), { status: 201 });
    }
    return new Response("{}", { status: opts.profileStatus ?? 201 });
  }) as typeof fetch;
  return { f, seen };
}

const WS = "11111111-2222-4333-8444-555555555555";

test("registerLocal registers a studio_worker with the app's session, makes the Studio profile and installs", async () => {
  const { paths, deps } = setup();
  const api = fakeApi();
  const r = await local.registerLocal({ name: "Edit bay Mac", workspaceId: WS }, {
    ...deps, apiUrl: "http://127.0.0.1:8801/", fetch: api.f, sessionCookie: async () => "better-auth.session_token=abc",
  });
  assert.equal(r.token, TOKEN); // once, for the dialog
  assert.equal(r.computerId, "c0ffee00-0000-4000-8000-000000000001");
  assert.equal(r.studioProfile, "created");
  assert.deepEqual(api.seen.map((s) => s.url), ["http://127.0.0.1:8801/api/v1/fos/compute/machines", "http://127.0.0.1:8801/api/v1/fos/studio/workers"]);
  assert.deepEqual(api.seen[0].body, { name: "Edit bay Mac", platform: "macos", role: "studio_worker" });
  assert.deepEqual(api.seen[1].body, { computer_id: "c0ffee00-0000-4000-8000-000000000001", can_grade: false });
  for (const s of api.seen) {
    assert.equal(s.headers.cookie, "better-auth.session_token=abc");
    assert.equal(s.headers["x-workspace-id"], WS);
  }
  // This Mac reaches FounderOS where the app does, not the LAN address the install info names.
  assert.equal(JSON.parse(await fs.readFile(paths.configPath, "utf8")).api_url, "http://127.0.0.1:8801");
});

test("registerLocal: a member's Mac installs and says the Studio profile needs an admin", async () => {
  const { deps } = setup();
  const r = await local.registerLocal({ name: "Mac", workspaceId: WS }, {
    ...deps, apiUrl: "http://127.0.0.1:8801", fetch: fakeApi({ profileStatus: 403 }).f, sessionCookie: async () => "c=1",
  });
  assert.equal(r.studioProfile, "needs_admin");
  assert.equal(r.installed, true);
});

test("registerLocal refusals", async () => {
  const { deps } = setup();
  const base = { ...deps, apiUrl: "http://127.0.0.1:8801", fetch: fakeApi().f, sessionCookie: async () => "c=1" };
  await assert.rejects(local.registerLocal({ name: "Mac", workspaceId: WS }, { ...base, sessionCookie: async () => null }), /Sign in to FounderOS first/);
  await assert.rejects(local.registerLocal({ name: "", workspaceId: WS }, base), /1 to 60 characters/);
  await assert.rejects(local.registerLocal({ name: "Mac", workspaceId: "x" }, base), /No workspace/);
  await assert.rejects(local.registerLocal({ name: "Mac", workspaceId: WS }, { ...base, fetch: fakeApi({ machineStatus: 409 }).f }),
    /FounderOS didn't add this Mac: This workspace already has 20 Macs\./);
});
