// Electron smoke for "This Mac" (spec/modules/M06-compute.md 6.4 step 2, item
// M06-U05): window.fos.worker installs the FounderOS watcher, reports its
// status and uninstalls it, with launchctl stubbed and every path in a
// temporary folder. The window stays hidden (FOS_HIDE_WINDOW=1, SPEC 6.15).

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { interceptFileChoosers } from "./file-chooser";

const desktopDir = path.resolve(__dirname, "../..");
const fixtureDir = path.join(__dirname, "fixture");
const TOKEN = "fosw_0123456789abcdef0123456789abcdef_c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0";
const WS = "11111111-2222-4333-8444-555555555555";

test.skip(process.platform !== "darwin", "This Mac setup is macOS only");

function tmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `fos-worker-${prefix}-`));
}

async function listen(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const a = server.address();
  if (!a || typeof a === "string") throw new Error("server did not bind");
  return { url: `http://127.0.0.1:${a.port}`, close: () => new Promise((r) => server.close(() => r())) };
}

function serveFixture(): Promise<{ url: string; close: () => Promise<void> }> {
  return listen((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url || "/", "http://x").pathname);
    let file = path.join(fixtureDir, path.normalize(pathname));
    if (!file.startsWith(fixtureDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(fixtureDir, "index.html");
    res.writeHead(200, { "Content-Type": file.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" });
    fs.createReadStream(file).pipe(res);
  });
}

interface Seen {
  method: string;
  path: string;
  cookie: string | undefined;
  workspace: string | undefined;
  body: unknown;
}

function fakeApi(seen: Seen[]): Promise<{ url: string; close: () => Promise<void> }> {
  return listen((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const p = new URL(req.url || "/", "http://x").pathname;
      if (p.startsWith("/api/v1/fos/")) {
        seen.push({ method: req.method || "", path: p, cookie: req.headers.cookie, workspace: req.headers["x-workspace-id"] as string, body: raw ? JSON.parse(raw) : null });
      }
      res.setHeader("Content-Type", "application/json");
      if (req.method === "POST" && p === "/api/v1/fos/compute/machines") {
        res.writeHead(201);
        res.end(JSON.stringify({ computer: { id: "c0ffee00-0000-4000-8000-000000000001", status: "waiting" }, token: TOKEN, install: { api_url: "http://127.0.0.1:8801", reachable: false } }));
        return;
      }
      if (req.method === "POST" && p === "/api/v1/fos/studio/workers") {
        res.writeHead(201);
        res.end(JSON.stringify({ id: "w1" }));
        return;
      }
      res.writeHead(404);
      res.end("{}");
    });
  });
}

interface Env {
  root: string;
  support: string;
  agents: string;
  state: string;
  launchctlLog: string;
  vars: Record<string, string>;
}

function workerEnv(): Env {
  const root = tmp("root");
  const support = path.join(root, "support");
  const agents = path.join(root, "agents");
  const state = path.join(root, "state");
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  const launchctlLog = path.join(root, "launchctl.log");
  const launchctl = path.join(bin, "launchctl");
  fs.writeFileSync(launchctl, `#!/bin/sh
echo "$@" >> "${launchctlLog}"
if [ "$1" = print ]; then printf 'gui/x/com.founderos.watcher = {\\n\\tstate = running\\n\\tpid = 777\\n}\\n'; fi
exit 0
`, { mode: 0o755 });
  const watcher = path.join(bin, "fos-watcher");
  fs.writeFileSync(watcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return {
    root, support, agents, state, launchctlLog,
    vars: { FOS_WORKER_HOME: support, FOS_LAUNCH_AGENTS_DIR: agents, FOS_WORKER_STATE: state, FOS_LAUNCHCTL: launchctl, FOS_WATCHER_BIN: watcher },
  };
}

async function launch(env: Record<string, string>): Promise<ElectronApplication> {
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || ["FOS_WEB_URL", "FOS_WEB_PORT", "FOS_RENDERER_DIR", "FOUNDEROS_API_URL"].includes(k)) continue;
    base[k] = v;
  }
  const app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: {
      ...base,
      FOUNDEROS_USER_DATA_DIR: tmp("profile"),
      FOUNDEROS_HOME: tmp("home"),
      FOUNDEROS_NO_GLOBAL_SHORTCUTS: "1",
      FOS_HIDE_WINDOW: "1",
      // Never the default 43821, which a developer's running dev app holds.
      FOS_DEV_OAUTH_RELAY_PORT: "0",
      ...env,
    },
  });
  // Never the native file picker on the owner's screen (file-chooser.ts).
  return interceptFileChoosers(app);
}

test("this mac installs watcher (launchctl stubbed)", async () => {
  const web = await serveFixture();
  const w = workerEnv();
  const app = await launch({ ...w.vars, FOS_WEB_URL: `${web.url}/`, FOUNDEROS_API_URL: "http://127.0.0.1:9" });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    expect(await page.evaluate(() => typeof (globalThis as unknown as { fos?: { worker?: { installLocal?: unknown } } }).fos?.worker?.installLocal)).toBe("function");
    const result = await page.evaluate(
      (a) => (globalThis as unknown as { fos: { worker: { installLocal: (x: unknown) => Promise<unknown> } } }).fos.worker.installLocal(a),
      { token: TOKEN, apiUrl: "http://127.0.0.1:8801/" },
    );
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(result).toMatchObject({ installed: true, label: "com.founderos.watcher", tokenHint: `ending ${TOKEN.slice(-4)}` });

    const cfg = path.join(w.support, "worker.json");
    expect(fs.statSync(cfg).mode & 0o777).toBe(0o600);
    expect(JSON.parse(fs.readFileSync(cfg, "utf8"))).toEqual({ api_url: "http://127.0.0.1:8801", token: TOKEN });
    const plist = path.join(w.agents, "com.founderos.watcher.plist");
    const xml = fs.readFileSync(plist, "utf8");
    expect(xml).toContain(`<string>${path.join(w.support, "bin", "fos-watcher")}</string><string>--config</string><string>${cfg}</string>`);
    expect(fs.statSync(path.join(w.support, "bin", "fos-watcher")).mode & 0o111).toBe(0o111);
    const uid = process.getuid!();
    expect(fs.readFileSync(w.launchctlLog, "utf8").trim().split("\n")).toEqual([
      `bootout gui/${uid}/com.founderos.watcher`,
      `bootstrap gui/${uid} ${plist}`,
    ]);

    const status = await page.evaluate(() => (globalThis as unknown as { fos: { worker: { status: () => Promise<unknown> } } }).fos.worker.status());
    expect(status).toMatchObject({ supported: true, installed: true, loaded: true, running: true, pid: 777, apiUrl: "http://127.0.0.1:8801", tokenHint: `ending ${TOKEN.slice(-4)}` });
    expect(JSON.stringify(status)).not.toContain(TOKEN);

    await expect(page.evaluate(() =>
      (globalThis as unknown as { fos: { worker: { installLocal: (x: unknown) => Promise<unknown> } } }).fos.worker.installLocal({ token: "fosw_bad", apiUrl: "http://x" }),
    )).rejects.toThrow(/isn't a FounderOS machine token/);

    const removed = await page.evaluate(() => (globalThis as unknown as { fos: { worker: { uninstall: () => Promise<{ removed: string[] }> } } }).fos.worker.uninstall());
    expect(removed.removed.sort()).toEqual([cfg, plist].sort());
    expect(fs.existsSync(cfg)).toBe(false);
    expect(fs.readFileSync(w.launchctlLog, "utf8")).toContain(`bootout gui/${uid}/com.founderos.watcher`);
  } finally {
    await app.close();
    await web.close();
  }
});

test("this mac registers as a studio worker with the app's session, then installs", async () => {
  const web = await serveFixture();
  const seen: Seen[] = [];
  const api = await fakeApi(seen);
  const w = workerEnv();
  const app = await launch({ ...w.vars, FOS_WEB_URL: `${web.url}/`, FOUNDEROS_API_URL: api.url });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await app.evaluate(async ({ session }, url) => {
      await session.defaultSession.cookies.set({ url, name: "better-auth.session_token", value: "test-session", secure: true, sameSite: "no_restriction", httpOnly: true });
    }, api.url);
    const r = (await page.evaluate(
      (a) => (globalThis as unknown as { fos: { worker: { registerLocal: (x: unknown) => Promise<unknown> } } }).fos.worker.registerLocal(a),
      { name: "Edit bay Mac", workspaceId: WS },
    )) as { token: string; computerId: string; studioProfile: string; installed: boolean };
    expect(r).toMatchObject({ installed: true, computerId: "c0ffee00-0000-4000-8000-000000000001", studioProfile: "created", token: TOKEN });
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /api/v1/fos/compute/machines", "POST /api/v1/fos/studio/workers"]);
    expect(seen[0].body).toEqual({ name: "Edit bay Mac", platform: "macos", role: "studio_worker" });
    for (const s of seen) {
      expect(s.cookie).toBe("better-auth.session_token=test-session");
      expect(s.workspace).toBe(WS);
    }
    expect(JSON.parse(fs.readFileSync(path.join(w.support, "worker.json"), "utf8")).api_url).toBe(api.url);
  } finally {
    await app.close();
    await api.close();
    await web.close();
  }
});
