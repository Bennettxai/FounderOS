// W13-08, W13-09, W13-12 in the real Electron main process, hidden
// (FOS_HIDE_WINDOW=1): the BusinessOS desktop window and the Canopy window,
// the desktop's terminal-only preload, and the operator header.
//
// The main window loads its page from a stub API server (FOS_WEB_URL and
// FOUNDEROS_API_URL both point at it, as D9 does with the real server), the
// desktop origin is a second stub (FOS_DESKTOP_PORT), and an echo server on
// a third port shows the header never leaves the API origin.

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launch } from "./helpers";
import { WORKSPACE, apiStub, plainStub, secretFile, type Stub } from "./w13-stubs";

let app: ElectronApplication;
let api: Stub;
let desktop: Stub;
let other: Stub;
let secret: string;
let main: Page;

const fos = (page: Page) => page as Page;

async function windowWhere(match: (url: string) => boolean): Promise<Page> {
  await expect.poll(() => app.windows().some((w) => match(w.url())), { timeout: 15_000 }).toBe(true);
  return app.windows().find((w) => match(w.url()))!;
}

function browserWindows() {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => ({ id: w.id, url: w.webContents.getURL(), visible: w.isVisible() })),
  );
}

type Created = { id: number; preload: string | null; sandbox: boolean } | null;
function created() {
  return app.evaluate(() => (globalThis as unknown as { __fosMainDiagnostics: { w13Windows(): { desktop: Created; canopy: Created } } }).__fosMainDiagnostics.w13Windows());
}

// Renderers are OS-sandboxed (getAppMetrics), as W01-SEC-05b checks for the main window.
async function sandboxed(id: number): Promise<boolean | null> {
  return app.evaluate(({ app: a, BrowserWindow }, wid) => {
    const w = BrowserWindow.fromId(wid);
    const pid = w?.webContents.getOSProcessId();
    return a.getAppMetrics().find((m) => m.pid === pid)?.sandboxed ?? null;
  }, id);
}

test.beforeAll(async () => {
  const s = secretFile();
  secret = s.secret;
  api = await apiStub({ secret, operator: () => true });
  desktop = await plainStub("Desktop");
  other = await plainStub("Other");
  ({ app } = await launch({
    FOS_WEB_URL: `${api.url}/`,
    FOUNDEROS_API_URL: api.url,
    FOS_DESKTOP_PORT: String(desktop.port),
    FOS_OPERATOR_SECRET_FILE: s.file,
  }));
  main = await windowWhere((u) => u.startsWith(api.url));
  await main.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  await app?.close();
  await Promise.all([api?.close(), desktop?.close(), other?.close()]);
});

test("opens on deep link", async () => {
  await fos(main).evaluate(() => (globalThis as unknown as { fos: { openDesktop(m?: string, a?: string): Promise<void> } }).fos.openDesktop("terminal", "t1"));
  const win = await windowWhere((u) => u.startsWith(desktop.url));
  expect(new URL(win.url()).pathname).toBe("/window");
  expect(Object.fromEntries(new URL(win.url()).searchParams)).toEqual({ open: "terminal", app: "t1" });
  expect(desktop.seen.some((s) => s.path === "/window?open=terminal&app=t1")).toBe(true);
  // A module that isn't a simple id never reaches the URL.
  await fos(main).evaluate(() => (globalThis as unknown as { fos: { openDesktop(m?: string): Promise<void> } }).fos.openDesktop("../../api/x"));
  const wins = (await browserWindows()).filter((w) => w.url.startsWith(desktop.url));
  expect(wins).toHaveLength(1);
  expect(new URL(wins[0].url).search).toBe("?open=terminal&app=t1");
  for (const w of await browserWindows()) expect(w.visible, w.url).toBe(false); // FOS_HIDE_WINDOW
});

test("second call focuses", async () => {
  const before = (await browserWindows()).filter((w) => w.url.startsWith(desktop.url));
  await fos(main).evaluate(() => (globalThis as unknown as { fos: { openDesktop(): Promise<void> } }).fos.openDesktop());
  await fos(main).evaluate(() => (globalThis as unknown as { fos: { openDesktop(m: string): Promise<void> } }).fos.openDesktop("notes"));
  const after = (await browserWindows()).filter((w) => w.url.startsWith(desktop.url));
  expect(after).toHaveLength(1);
  expect(after[0].id).toBe(before[0].id);
  expect(new URL(after[0].url).searchParams.get("open")).toBe("notes");
});

test("off-origin navigation blocked", async () => {
  const win = await windowWhere((u) => u.startsWith(desktop.url));
  const start = win.url();
  await win.evaluate((to) => {
    (globalThis as unknown as { location: { href: string } }).location.href = to;
  }, `${other.url}/stolen`);
  await win.waitForTimeout(800);
  expect(win.url()).toBe(start);
  expect(other.seen.some((s) => s.path === "/stolen")).toBe(false);
  // A new window to another origin is refused too (and http: never opens outside).
  const opened = await win.evaluate((to) => (globalThis as unknown as { open(u: string): unknown }).open(to) === null, `${other.url}/popup`);
  expect(opened).toBe(true);
  expect((await browserWindows()).some((w) => w.url.startsWith(other.url))).toBe(false);
});

test("desktop exposes terminal only", async () => {
  const win = await windowWhere((u) => u.startsWith(desktop.url));
  const bridges = await win.evaluate(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    const electron = g.electron as Record<string, unknown> | undefined;
    return {
      electron: electron ? Object.keys(electron) : null,
      terminal: electron ? Object.keys(electron.terminal as object).sort() : null,
      fos: typeof g.fos,
      require: typeof g.require,
      process: typeof g.process,
    };
  });
  expect(bridges).toEqual({
    electron: ["terminal"],
    terminal: ["available", "create", "input", "kill", "list", "onData", "onExit", "reconnect", "resize"],
    fos: "undefined",
    require: "undefined",
    process: "undefined",
  });
  const w = (await browserWindows()).find((x) => x.url.startsWith(desktop.url))!;
  const c = (await created()).desktop!;
  expect(c.id).toBe(w.id);
  expect(c.preload).toMatch(/preload[\\/]desktop\.js$/);
  expect(c.sandbox).toBe(true);
  await expect.poll(() => sandboxed(w.id), { timeout: 5000 }).toBe(true);
  // The main window keeps no window.electron (W01-SEC-05a).
  expect(await main.evaluate(() => typeof (globalThis as Record<string, unknown>).electron)).toBe("undefined");
});

test("desktop terminal runs on the local pty", async () => {
  // The desktop window's main frame on the desktop origin is W13's one
  // allowance for fos:local-pty:* (ipc/sender.ts); the stub server says this
  // is operator mode.
  const win = await windowWhere((u) => u.startsWith(desktop.url));
  const out = await win.evaluate(async () => {
    type T = {
      available(): Promise<{ available: boolean }>;
      create(o: object): Promise<{ id?: string; error?: string }>;
      input(id: string, d: string): void;
      kill(id: string): Promise<unknown>;
      onData(cb: (p: { id: string; data: string }) => void): () => void;
    };
    const t = (globalThis as unknown as { electron: { terminal: T } }).electron.terminal;
    const avail = await t.available();
    // Upstream's shape passes shell and env; both are dropped.
    const r = await t.create({ cols: 90, rows: 20, shell: "/usr/bin/python3", env: { FOS_EVIL: "1" } });
    if (!r.id) return { avail, error: r.error, text: "" };
    let text = "";
    const off = t.onData((p) => {
      if (p.id === r.id) text += p.data;
    });
    t.input(r.id, "echo desk-$((6*7)) $0 ${FOS_EVIL:-clean}\r");
    const deadline = Date.now() + 20_000;
    while (!/desk-42 \S+ clean/.test(text) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 100));
    off();
    await t.kill(r.id);
    return { avail, error: null, text };
  });
  expect(out.avail).toEqual({ available: true });
  expect(out.error).toBeNull();
  expect(out.text).toMatch(/desk-42 -?(\/bin\/)?(zsh|bash|sh|fish) clean/);
});

test("canopy window has no preload", async () => {
  await main.evaluate((ws) => (globalThis as unknown as { fos: { openCanopy(w: string): Promise<void> } }).fos.openCanopy(ws), WORKSPACE);
  const win = await windowWhere((u) => u.startsWith(`${api.url}/canopy/`));
  expect(new URL(win.url()).searchParams.get("ws")).toBe(WORKSPACE);
  const bridges = await win.evaluate(() => ({
    electron: typeof (globalThis as Record<string, unknown>).electron,
    fos: typeof (globalThis as Record<string, unknown>).fos,
  }));
  expect(bridges).toEqual({ electron: "undefined", fos: "undefined" });
  const w = (await browserWindows()).find((x) => x.url.startsWith(`${api.url}/canopy/`))!;
  const c = (await created()).canopy!;
  expect(c.id).toBe(w.id);
  expect(c.preload).toBeNull();
  expect(c.sandbox).toBe(true);
  await expect.poll(() => sandboxed(w.id), { timeout: 5000 }).toBe(true);
  // A second call focuses the same window.
  await main.evaluate((ws) => (globalThis as unknown as { fos: { openCanopy(w: string): Promise<void> } }).fos.openCanopy(ws), WORKSPACE);
  expect((await browserWindows()).filter((x) => x.url.startsWith(`${api.url}/canopy/`))).toHaveLength(1);
  // Not a workspace id: refused, nothing opens.
  const refused = await main.evaluate(() =>
    (globalThis as unknown as { fos: { openCanopy(w: string): Promise<void> } }).fos.openCanopy("../../x").then(
      () => "opened",
      (e: Error) => e.message,
    ),
  );
  expect(refused).toContain("pass its id");
  // Locked to /canopy/: the web app's own pages are not Canopy's window's.
  await win.evaluate((to) => {
    (globalThis as unknown as { location: { href: string } }).location.href = to;
  }, `${api.url}/settings`);
  await win.waitForTimeout(800);
  expect(new URL(win.url()).pathname).toBe("/canopy/");
});

test("operator header on local api only", async () => {
  const marker = `m${Date.now()}`;
  await main.evaluate(async ({ base, m }) => {
    await fetch(`${base}/api/v1/fos/local/operator?${m}`, { credentials: "include" });
    await fetch(`${base}/api/v1/fos/canopy/status?${m}`, { credentials: "include" });
    await fetch(`${base}/api/v1/fos/home?${m}`, { credentials: "include" });
    await fetch(`${base}/canopyx?${m}`, { credentials: "include" });
    // A page that forges the header has it dropped.
    await fetch(`${base}/api/v1/fos/home?forged-${m}`, { headers: { "X-FOS-Operator": "guess" } });
  }, { base: api.url, m: marker });
  const byPath = (p: string) => api.seen.find((s) => s.path === p)?.headers["x-fos-operator"];
  expect(byPath(`/api/v1/fos/local/operator?${marker}`)).toBe(secret);
  expect(byPath(`/api/v1/fos/canopy/status?${marker}`)).toBe(secret);
  expect(byPath(`/api/v1/fos/home?${marker}`)).toBeUndefined();
  expect(byPath(`/canopyx?${marker}`)).toBeUndefined();
  expect(api.seen.find((s) => s.path === `/api/v1/fos/home?forged-${marker}`)?.headers["x-fos-operator"]).toBe("guess"); // not a W13 path: left alone, and worthless
  // The page can't read the secret: the route doesn't echo it and window.fos holds none.
  const visible = await main.evaluate(async (base) => {
    const r = await fetch(`${base}/api/v1/fos/local/operator`, { credentials: "include" });
    const text = await r.text();
    const headers = [...r.headers.entries()].map(([k, v]) => `${k}:${v}`).join("\n");
    return { text, headers, fos: JSON.stringify((globalThis as unknown as { fos: object }).fos) };
  }, api.url);
  for (const v of Object.values(visible)) expect(v).not.toContain(secret);
  expect(JSON.parse(visible.text)).toEqual({ operator: true, reason: "ok" });
  // The desktop window's requests (its own origin) never get it.
  expect(desktop.seen.every((s) => s.headers["x-fos-operator"] === undefined)).toBe(true);
});

test("header on the canopy socket upgrade", async () => {
  const win = await windowWhere((u) => u.startsWith(`${api.url}/canopy/`));
  await win.reload();
  expect(await win.evaluate(() => (globalThis as unknown as { __ws: Promise<string> }).__ws)).toBe("open");
  const upgrades = api.seen.filter((s) => s.upgrade && s.path.startsWith("/canopy/socket/websocket"));
  expect(upgrades.length).toBeGreaterThan(0);
  expect(upgrades.at(-1)!.headers["x-fos-operator"]).toBe(secret);
});

test("not sent to other origins", async () => {
  const marker = `o${Date.now()}`;
  await main.evaluate(async ({ to, m }) => {
    await fetch(`${to}/api/v1/fos/local/operator?${m}`, { mode: "no-cors" });
    await fetch(`${to}/canopy/?${m}`, { mode: "no-cors" });
  }, { to: other.url, m: marker });
  const hits = other.seen.filter((s) => s.path.endsWith(marker));
  expect(hits).toHaveLength(2);
  for (const h of hits) expect(h.headers["x-fos-operator"]).toBeUndefined();
  // localhost is another host than 127.0.0.1: no header there either.
  await main.evaluate(async ({ port, m }) => {
    await fetch(`http://localhost:${port}/canopy/?lh-${m}`, { mode: "no-cors" }).catch(() => {});
  }, { port: api.port, m: marker });
  const lh = api.seen.find((s) => s.path === `/canopy/?lh-${marker}`);
  if (lh) expect(lh.headers["x-fos-operator"]).toBeUndefined();
});
