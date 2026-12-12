// T-05 to T-08 (P2 gate): terminals outlive the window, the app and an
// update, in the real main process, hidden (FOS_HIDE_WINDOW=1, through
// helpers.ts). The daemon runs in a temporary run folder on the test's own
// node; every test ends it (Quit completely, or a kill) so none is left.
//
// The session prints a counter, so "contiguous" is checkable: every number
// from the first seen to the last appears exactly once, in order.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, request as pwRequest, test, type ElectronApplication, type Page } from "@playwright/test";
import { enrolMfa } from "../../../web/tests/e2e/real-mfa";
import { desktopDir, launch, tempDir } from "./helpers";
import { apiStub, secretFile, type Stub } from "./w13-stubs";

type Term = {
  available(): Promise<{ ok: boolean; reason?: string }>;
  open(o: { cols: number; rows: number; cwd?: string }): Promise<{ sessionId: string }>;
  attach(id: string): Promise<{ snapshot: string; seq: number }>;
  detach(id: string): Promise<void>;
  input(id: string, d: string): Promise<void>;
  list(): Promise<{ id: string; pid: number; exited: boolean }[]>;
  quitCompletely(): Promise<void>;
};

let api: Stub;
let secret: { file: string; secret: string };
test.beforeAll(async () => {
  secret = secretFile();
  api = await apiStub({ secret: secret.secret, operator: () => true });
});
test.afterAll(async () => {
  await api?.close();
});

async function start(env: Record<string, string>): Promise<{ app: ElectronApplication; page: Page }> {
  const { app } = await launch({
    FOS_WEB_URL: `${api.url}/`,
    FOUNDEROS_API_URL: api.url,
    FOS_OPERATOR_SECRET_FILE: secret.file,
    ...env,
  });
  await expect.poll(() => app.windows().some((w) => w.url().startsWith(api.url)), { timeout: 15_000 }).toBe(true);
  const page = app.windows().find((w) => w.url().startsWith(api.url))!;
  await page.waitForLoadState("domcontentloaded");
  return { app, page };
}

// Open a session printing a counter every 100 ms; return its id and pid.
async function counter(page: Page): Promise<{ id: string; pid: number }> {
  return page.evaluate(async () => {
    const t = (globalThis as unknown as { fos: { term: Term } }).fos.term;
    const { sessionId } = await t.open({ cols: 120, rows: 40 });
    await t.input(sessionId, "i=0; while :; do echo tick-$i; i=$((i+1)); sleep 0.1; done\r");
    const s = (await t.list()).find((x) => x.id === sessionId)!;
    return { id: sessionId, pid: s.pid };
  });
}

// Attach and collect output for a while; return the tick numbers in order.
async function ticks(page: Page, id: string, ms: number): Promise<number[]> {
  const text = await page.evaluate(
    async ({ id, ms }) => {
      const t = (globalThis as unknown as { fos: { term: Term & { onOutput(cb: (e: { id: string; data: string }) => void): () => void } } }).fos.term;
      let out = "";
      const off = t.onOutput((e) => {
        if (e.id === id) out += e.data;
      });
      const { snapshot } = await t.attach(id);
      out = snapshot + out;
      await new Promise((r) => setTimeout(r, ms));
      off();
      await t.detach(id);
      return out;
    },
    { id, ms },
  );
  return [...text.matchAll(/tick-(\d+)/g)].map((m) => Number(m[1]));
}

function contiguous(n: number[]): boolean {
  for (let i = 1; i < n.length; i++) if (n[i] !== n[i - 1]! + 1) return false;
  return n.length > 0;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const sockets: string[] = [];
function runEnv(): Record<string, string> {
  const socket = path.join(tempDir("run"), "pty.sock");
  sockets.push(socket);
  return { FOS_PTY_DAEMON_SOCKET: socket };
}
test.afterEach(() => {
  for (const s of sockets.splice(0)) stopDaemonAt(s);
});

async function quitAll(page: Page) {
  await page.evaluate(() => (globalThis as unknown as { fos: { term: Term } }).fos.term.quitCompletely());
}

// Whatever happens in a test, no daemon it started outlives it: stop the
// one on its socket (found by lsof, so nothing else is touched).
function stopDaemonAt(socket: string) {
  try {
    const pids = execFileSync("lsof", ["-t", socket]).toString().trim().split("\n").map(Number).filter((p) => p > 0);
    for (const p of pids) {
      const cmd = execFileSync("ps", ["-o", "command=", "-p", String(p)]).toString();
      if (cmd.includes("pty-daemon")) process.kill(p, "SIGTERM");
    }
  } catch {
    // Nothing listens there.
  }
}

test("survives window close", async () => {
  const env = runEnv();
  const { app, page } = await start(env);
  try {
    const { id, pid } = await counter(page);
    expect((await ticks(page, id, 600)).length).toBeGreaterThan(2);
    // Close every window (a docked canvas window, a closed Terminals tab's
    // window): the session keeps running.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()));
    await new Promise((r) => setTimeout(r, 800));
    expect(alive(pid)).toBe(true);
    await app.evaluate(({ app: a }) => a.emit("activate"));
    await expect.poll(() => app.windows().some((w) => w.url().startsWith(api.url)), { timeout: 15_000 }).toBe(true);
    const again = app.windows().find((w) => w.url().startsWith(api.url))!;
    await again.waitForLoadState("domcontentloaded");
    const n = await ticks(again, id, 600);
    expect(contiguous(n)).toBe(true);
    expect(n[n.length - 1]!).toBeGreaterThan(10);
    await quitAll(again);
  } finally {
    await app.close();
  }
});

test("survives app quit and reattaches", async () => {
  const env = runEnv();
  const first = await start(env);
  const { id, pid } = await counter(first.page);
  const before = await ticks(first.page, id, 500);
  await first.app.close();
  // The app is gone; the shell isn't.
  await new Promise((r) => setTimeout(r, 1500));
  expect(alive(pid)).toBe(true);
  const second = await start(env);
  try {
    await expect
      .poll(() => second.page.evaluate(() => (globalThis as unknown as { fos: { term: Term } }).fos.term.list().then((l) => l.map((s) => s.id))), { timeout: 10_000 })
      .toContain(id);
    const after = await ticks(second.page, id, 500);
    // The screen after relaunch holds every tick since before the quit.
    expect(after[0]!).toBeLessThanOrEqual(before[before.length - 1]!);
    expect(contiguous(after)).toBe(true);
    expect(after[after.length - 1]!).toBeGreaterThan(before[before.length - 1]! + 10);
    await quitAll(second.page);
  } finally {
    await second.app.close();
  }
});

test("update handoff keeps the shell pid and the output contiguous", async () => {
  // Two daemon bundles that differ only in version, at one path, as an app
  // update replaces the bundle in place.
  // Inside desktop/, so the bundles resolve node-pty from desktop/node_modules
  // as the dev bundle does (a packaged bundle has it staged beside it).
  const dir = fs.mkdtempSync(path.join(desktopDir, "test-results", "pty-daemon-bundles-"));
  const build = (version: string) => {
    const out = path.join(dir, version);
    execFileSync("npx", ["vite", "build", "-c", "vite.pty-daemon.config.ts", "--logLevel", "error"], {
      cwd: desktopDir,
      env: { ...process.env, FOS_PTY_DAEMON_VERSION: version, FOS_PTY_DAEMON_OUT: out },
    });
    return path.join(out, "pty-daemon.cjs");
  };
  const oldBundle = build("2.2.0");
  const newBundle = build("2.2.1");
  const sha = (f: string) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  expect(sha(oldBundle)).not.toBe(sha(newBundle));
  const live = path.join(dir, "live", "pty-daemon.cjs");
  fs.mkdirSync(path.dirname(live));
  fs.copyFileSync(oldBundle, live);
  const sock = runEnv().FOS_PTY_DAEMON_SOCKET!;
  const env = { FOS_PTY_DAEMON_SOCKET: sock, FOS_PTY_DAEMON_BUNDLE: live };

  const first = await start({ ...env, FOS_PTY_DAEMON_SHA256: sha(oldBundle), FOS_PTY_DAEMON_EXPECT_VERSION: "2.2.0" });
  const { id, pid } = await counter(first.page);
  const before = await ticks(first.page, id, 500);
  await first.app.close();

  // The update: the new bundle replaces the old at the same path.
  fs.copyFileSync(newBundle, live);
  const second = await start({ ...env, FOS_PTY_DAEMON_SHA256: sha(newBundle), FOS_PTY_DAEMON_EXPECT_VERSION: "2.2.1" });
  try {
    await expect
      .poll(() => second.page.evaluate(() => (globalThis as unknown as { fos: { term: Term } }).fos.term.list().then((l) => l.map((s) => s.id))), { timeout: 20_000 })
      .toContain(id);
    const list = await second.page.evaluate(() => (globalThis as unknown as { fos: { term: Term } }).fos.term.list());
    expect(list.find((s) => s.id === id)!.pid).toBe(pid);
    expect(alive(pid)).toBe(true);
    const after = await ticks(second.page, id, 500);
    expect(contiguous(after), JSON.stringify({ before, after })).toBe(true);
    expect(after[0]!).toBeLessThanOrEqual(before[before.length - 1]!);
    expect(after[after.length - 1]!).toBeGreaterThan(before[before.length - 1]! + 5);
    // The daemon on the socket now reports the new version.
    const log = fs.readFileSync(path.join(path.dirname(sock), "pty-daemon.log"), "utf8");
    expect(log).toContain('"t":"started-handoff","code":"2.2.1"');
    await quitAll(second.page);
  } finally {
    await second.app.close();
  }
});

test("quit completely ends every session", async () => {
  const env = runEnv();
  const { app, page } = await start(env);
  try {
    const a = await counter(page);
    const b = await counter(page);
    await quitAll(page);
    await new Promise((r) => setTimeout(r, 1500));
    expect(alive(a.pid)).toBe(false);
    expect(alive(b.pid)).toBe(false);
    expect(fs.existsSync(env.FOS_PTY_DAEMON_SOCKET)).toBe(false);
    const list = await page.evaluate(() => (globalThis as unknown as { fos: { term: Term } }).fos.term.list());
    expect(list.every((s) => s.exited)).toBe(true);
  } finally {
    await app.close();
  }
});

test("daemon killed shows ended, not running", async () => {
  const env = runEnv();
  const { app, page } = await start(env);
  try {
    const { id } = await counter(page);
    const exits = page.evaluate(
      (id) =>
        new Promise<{ reason: string }>((resolve) => {
          const t = (globalThis as unknown as { fos: { term: { onExit(cb: (e: { id: string; reason: string }) => void): () => void; attach(id: string): Promise<unknown> } } }).fos.term;
          t.onExit((e) => e.id === id && resolve({ reason: e.reason }));
          void t.attach(id);
        }),
      id,
    );
    await new Promise((r) => setTimeout(r, 300));
    // Find the daemon by its socket and kill it outright.
    const pids = execFileSync("lsof", ["-t", env.FOS_PTY_DAEMON_SOCKET]).toString().trim().split("\n").map(Number);
    const mainPid = app.process().pid;
    for (const p of pids) if (p !== mainPid) process.kill(p, "SIGKILL");
    expect((await exits).reason).toBe("daemon_stopped");
    const list = await page.evaluate(() => (globalThis as unknown as { fos: { term: Term } }).fos.term.list());
    expect(list.find((s) => s.id === id)?.exited).toBe(true);
  } finally {
    await app.close();
  }
});

// T-17 (P2 gate): the panes of a terminal workspace come back after a quit.
// Against a real Go server of its own (scripts/fos/test-server.mjs: its own
// port, Redis and database under the fos_fin2 prefix; never :8801): the
// operator signs up, Electron main registers this Mac, two sessions open in
// a terminal workspace and the page's pane layout (WorkspaceState v1 with
// the two session ids) is saved in fos_term_layouts. After the app quits
// and starts again, the window reads the same layout from Go and both of
// its sessions are still running in the daemon, output contiguous.
type RealServer = { url: string; stop(): Promise<void>; logs: string[] };

// scripts/fos/test-server.mjs is ESM (import.meta) and this suite runs as
// CommonJS, so it is loaded with a real dynamic import at run time.
const esmImport = new Function("u", "return import(u)") as (u: string) => Promise<{ startTestServer(o: { prefix: string; env: Record<string, string> }): Promise<RealServer> }>;
const testServer = () => esmImport(pathToFileURL(path.resolve(desktopDir, "..", "scripts", "fos", "test-server.mjs")).href);

test("panes restored after quit", async () => {
  test.setTimeout(600_000);
  const op = secretFile();
  const srv = await (await testServer()).startTestServer({ prefix: "fos_fin2", env: { FOS_OPERATOR_SECRET: op.secret } });
  const userData = tempDir("profile");
  const env = { ...runEnv(), FOS_WEB_URL: `${srv.url}/`, FOUNDEROS_API_URL: srv.url, FOS_OPERATOR_SECRET_FILE: op.file };
  const apiCtx = await pwRequest.newContext({ baseURL: srv.url });
  let app: ElectronApplication | null = null;
  try {
    // The install's first account is its operator.
    const csrf = ((await (await apiCtx.get("/api/v1/auth/csrf")).json()) as { csrf_token: string }).csrf_token;
    const h = { "X-CSRF-Token": csrf };
    const up = await apiCtx.post("/api/v1/auth/sign-up/email", { headers: h, data: { email: "t17-owner@fin2.test", password: "t17-panes-Passw0rd!", name: "T17 Owner" } });
    expect(up.status(), await up.text()).toBeLessThan(300);
    await enrolMfa(apiCtx, h);
    const wsRes = await apiCtx.post("/api/v1/workspaces", { headers: h, data: { name: "T-17 panes" } });
    expect(wsRes.status(), await wsRes.text()).toBeLessThan(300);
    const wsBody = (await wsRes.json()) as { id?: string; workspace?: { id: string } };
    const workspace = wsBody.id ?? wsBody.workspace?.id ?? "";
    expect(workspace).toMatch(/^[0-9a-f-]{36}$/);
    const cookies = (await apiCtx.storageState()).cookies;

    const boot = async (): Promise<{ app: ElectronApplication; page: Page }> => {
      const { app: a } = await launch(env, { userData });
      await expect.poll(() => a.windows().some((w) => w.url().startsWith(srv.url)), { timeout: 30_000 }).toBe(true);
      const page = a.windows().find((w) => w.url().startsWith(srv.url))!;
      await page.waitForLoadState("domcontentloaded");
      await a.evaluate(
        async ({ session }, o) => {
          for (const c of o.cookies) {
            await session.defaultSession.cookies.set({ url: o.url, name: c.name, value: c.value, path: c.path, httpOnly: c.httpOnly, secure: c.secure, expirationDate: c.expires > 0 ? c.expires : undefined });
          }
          await session.defaultSession.cookies.flushStore();
        },
        { url: srv.url, cookies },
      );
      await page.evaluate((ws) => localStorage.setItem("fos-workspace-id", ws), workspace);
      return { app: a, page };
    };

    // First run: Electron main registers this Mac (Q-T-8), then a project
    // and a terminal workspace on it, two sessions, and the page's layout.
    const first = await boot();
    app = first.app;
    await first.page.evaluate(() => (globalThis as unknown as { fos: { term: { registerMachine(): Promise<unknown> } } }).fos.term.registerMachine());
    const machines = JSON.parse(fs.readFileSync(path.join(userData, "terminals", "machines.json"), "utf8")) as Record<string, { machineId?: string }>;
    const machine = machines[workspace]?.machineId ?? "";
    expect(machine).toMatch(/^[0-9a-f-]{36}$/);
    const local = { ...h, "X-Workspace-ID": workspace, "X-FOS-Operator": op.secret, "X-FOS-Machine-ID": machine };
    const repo = fs.realpathSync(tempDir("t17-repo"));
    const proj = await apiCtx.post("/api/v1/fos/terminals/projects", { headers: local, data: { name: "t17", repo_path: repo } });
    expect(proj.status(), await proj.text()).toBe(201);
    const tws = await apiCtx.post("/api/v1/fos/terminals/workspaces", {
      headers: local,
      data: { project_id: ((await proj.json()) as { id: string }).id, kind: "local", path: repo, branch: "main", name: "main" },
    });
    expect(tws.status(), await tws.text()).toBe(201);
    const termWs = ((await tws.json()) as { id: string }).id;
    const one = await counter(first.page);
    const two = await counter(first.page);
    const layout = {
      version: 1,
      activeTabId: "tab-1",
      tabs: [
        {
          id: "tab-1",
          createdAt: Date.now(),
          activePaneId: "pane-1",
          layout: { type: "split", direction: "horizontal", first: { type: "pane", paneId: "pane-1" }, second: { type: "pane", paneId: "pane-2" }, splitPercentage: 50 },
          panes: {
            "pane-1": { id: "pane-1", kind: "terminal", data: { sessionId: one.id } },
            "pane-2": { id: "pane-2", kind: "terminal", data: { sessionId: two.id } },
          },
        },
      ],
    };
    const put = await apiCtx.put(`/api/v1/fos/terminals/workspaces/${termWs}/layout`, { headers: local, data: layout });
    expect(put.status(), await put.text()).toBe(200);
    const before = await ticks(first.page, one.id, 500);
    await first.app.close();
    app = null;
    await new Promise((r) => setTimeout(r, 1500));
    expect(alive(one.pid) && alive(two.pid)).toBe(true);

    // Second run: the window reads the layout back from Go and every pane's
    // session is still in the daemon.
    const second = await boot();
    app = second.app;
    const restored = (await second.page.evaluate(
      async (o) => {
        const r = await fetch(`/api/v1/fos/terminals/workspaces/${o.tw}/layout`, { credentials: "include", headers: { "X-Workspace-ID": o.ws } });
        return { status: r.status, body: (await r.json()) as { tabs: { panes: Record<string, { data: { sessionId: string | null } }> }[] } };
      },
      { tw: termWs, ws: workspace },
    ));
    expect(restored.status).toBe(200);
    const ids = restored.body.tabs.flatMap((t) => Object.values(t.panes).map((p) => p.data.sessionId));
    expect(ids.sort()).toEqual([one.id, two.id].sort());
    await expect
      .poll(() => second.page.evaluate(() => (globalThis as unknown as { fos: { term: Term } }).fos.term.list().then((l) => l.filter((s) => !s.exited).map((s) => s.id))), { timeout: 10_000 })
      .toEqual(expect.arrayContaining([one.id, two.id]));
    const after = await ticks(second.page, one.id, 500);
    expect(after[0]!).toBeLessThanOrEqual(before[before.length - 1]!);
    expect(contiguous(after)).toBe(true);
    expect(contiguous(await ticks(second.page, two.id, 500))).toBe(true);
    await quitAll(second.page);
  } finally {
    await app?.close().catch(() => undefined);
    await apiCtx.dispose();
    await srv.stop();
  }
});
