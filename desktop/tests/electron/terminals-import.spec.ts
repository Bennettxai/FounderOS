// T-41 (the web half, end to end): "Import from other tools" on the
// Terminals page, in the real main process, hidden (FOS_HIDE_WINDOW=1,
// through helpers.ts), against a real Go server of its own
// (scripts/fos/test-server.mjs: its own port, Redis and database under the
// fos_timp prefix; never :8801, :5300 or a server on :25432) serving a
// production build of web/.
//
// HOME is S's canary home (desktop/tests/fixtures/s22/build.ts), moved in
// inside main only, so the importer reads it through S's read guard exactly
// as it would the owner's and nothing reads the owner's dot folders. The
// operator opens the review sheet, saves the ticked rows ("Save setup (N)")
// through fos:import:preview and fos:import:commit, and Go stores them. No
// canary reaches the renderer (its DOM, its console, either IPC answer), Go
// (its rows and its log) or main's output; the commit carries exactly the
// rows the sheet showed ticked; a second save updates the same rows; and a
// project removed from Terminals comes back on the next save, counted as
// restored (CR82).

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, request as pwRequest, test, type ElectronApplication } from "@playwright/test";
import { enrolMfa } from "../../../web/tests/e2e/real-mfa";
import { buildS22Home } from "../fixtures/s22/build";
import { stopDaemonAt } from "../fixtures/s22/electron";
import { desktopDir, launch, tempDir } from "./helpers";
import { secretFile } from "./w13-stubs";

type RealServer = { url: string; stop(): Promise<void>; logs: string[] };
type TestServerModule = {
  startTestServer(o: { prefix: string; webDir: string; env: Record<string, string> }): Promise<RealServer>;
  buildWebInto(dir?: string): Promise<string>;
};

// scripts/fos/test-server.mjs is ESM (import.meta) and this suite runs as
// CommonJS, so it is loaded with a real dynamic import at run time.
const esmImport = new Function("u", "return import(u)") as (u: string) => Promise<TestServerModule>;
const testServer = () => esmImport(pathToFileURL(path.resolve(desktopDir, "..", "scripts", "fos", "test-server.mjs")).href);

type Captured = { answers: string[]; commits: { rowIds?: string[] }[] };

test("import from other tools: review, save and save again through the real IPC and Go, with no canary in the renderer", async () => {
  test.setTimeout(900_000);
  const fx = buildS22Home();
  const op = secretFile();
  const ts = await testServer();
  const webDir = await ts.buildWebInto(path.join(tempDir("timp-web"), "dist"));
  const srv = await ts.startTestServer({ prefix: process.env.FOS_TEST_DB_PREFIX || "fos_timp", webDir, env: { FOS_OPERATOR_SECRET: op.secret } });
  const socket = path.join(tempDir("timp-run"), "pty.sock");
  const userData = tempDir("timp-profile");
  const apiCtx = await pwRequest.newContext({ baseURL: srv.url });
  let app: ElectronApplication | null = null;
  let mainLogs: string[] = [];
  const consoleLines: string[] = [];
  try {
    // The install's first account is its operator.
    const csrf = ((await (await apiCtx.get("/api/v1/auth/csrf")).json()) as { csrf_token: string }).csrf_token;
    const h = { "X-CSRF-Token": csrf };
    const up = await apiCtx.post("/api/v1/auth/sign-up/email", { headers: h, data: { email: "timp-owner@timp.test", password: "timp-import-Passw0rd!", name: "Import Owner" } });
    expect(up.status(), await up.text()).toBeLessThan(300);
    await enrolMfa(apiCtx, h);
    const wsRes = await apiCtx.post("/api/v1/workspaces", { headers: h, data: { name: "T-41 import" } });
    expect(wsRes.status(), await wsRes.text()).toBeLessThan(300);
    const wsBody = (await wsRes.json()) as { id?: string; workspace?: { id: string } };
    const workspace = wsBody.id ?? wsBody.workspace?.id ?? "";
    expect(workspace).toMatch(/^[0-9a-f-]{36}$/);
    // First-run onboarding done, so the page opens instead of /welcome.
    const done = await apiCtx.post("/api/v1/fos/settings/onboarding/complete", { headers: { ...h, "X-Workspace-ID": workspace } });
    expect(done.status(), await done.text()).toBeLessThan(300);
    const cookies = (await apiCtx.storageState()).cookies;

    const launched = await launch(
      {
        FOS_WEB_URL: `${srv.url}/`,
        FOUNDEROS_API_URL: srv.url,
        FOS_OPERATOR_SECRET_FILE: op.file,
        FOS_PTY_DAEMON_SOCKET: socket,
        FOS_WORKTREES_DIR: path.join(fx.home, "FounderOS", "worktrees"),
      },
      { userData },
    );
    app = launched.app;
    mainLogs = launched.logs;
    await expect.poll(() => app!.windows().some((w) => w.url().startsWith(srv.url)), { timeout: 30_000 }).toBe(true);
    const page = app.windows().find((w) => w.url().startsWith(srv.url))!;
    page.on("console", (m) => consoleLines.push(m.text()));
    page.on("pageerror", (e) => consoleLines.push(`pageerror: ${e.message}`));
    await page.waitForLoadState("domcontentloaded");
    // HOME moves to the canary home inside main, before anything local runs;
    // the session cookie goes into Electron's own session.
    await app.evaluate(
      async ({ session }, o) => {
        process.env.HOME = o.home;
        for (const c of o.cookies) {
          await session.defaultSession.cookies.set({ url: o.url, name: c.name, value: c.value, path: c.path, httpOnly: c.httpOnly, secure: c.secure, expirationDate: c.expires > 0 ? c.expires : undefined });
        }
        await session.defaultSession.cookies.flushStore();
      },
      { home: fx.home, url: srv.url, cookies },
    );
    // What main hands the renderer, and what the renderer asks to save, at the IPC itself.
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { __timp: Captured };
      g.__timp = { answers: [], commits: [] };
      const m = (ipcMain as unknown as { _invokeHandlers: Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>> })._invokeHandlers;
      for (const ch of ["fos:import:preview", "fos:import:commit"]) {
        const h = m.get(ch);
        if (!h) throw new Error(`no handler for ${ch}`);
        m.set(ch, async (e, ...a) => {
          if (ch === "fos:import:commit") g.__timp.commits.push(JSON.parse(JSON.stringify(a[0])) as { rowIds?: string[] });
          try {
            const r = await h(e, ...a);
            g.__timp.answers.push(JSON.stringify(r));
            return r;
          } catch (err) {
            g.__timp.answers.push(`error: ${(err as Error).message}`);
            throw err;
          }
        });
      }
    });
    await page.evaluate((ws) => localStorage.setItem("fos-workspace-id", ws), workspace);
    await page.goto(`${srv.url}/terminals`);
    await expect(page.locator('[data-slot="terminals-page"]')).toBeVisible({ timeout: 30_000 });
    // As the operator, in the app: Local is on.
    await expect(page.getByRole("button", { name: "Local", exact: true })).toBeEnabled({ timeout: 30_000 });
    // Straight after the cold load, with no wait: the page's own requests
    // spent Go's per-IP burst, but main's operator check and This Mac's
    // registration (Q-T-8) carry the operator secret from loopback, so Go
    // doesn't count them, and main retries any 429 rather than reading it
    // as "not the operator".
    expect(
      await page.evaluate(() =>
        (globalThis as unknown as { fos: { term: { registerMachine(): Promise<unknown> } } }).fos.term.registerMachine().then(
          () => "ok",
          (e: Error) => e.message,
        ),
      ),
    ).toBe("ok");

    const sheet = page.locator('[data-slot="import-sheet"]');
    const ticked = () => sheet.locator('[data-slot="import-row"][data-ticked="true"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-row")!));
    const openSheet = async () => {
      await page.locator('[data-region="header"]').getByRole("button", { name: "Import from other tools" }).click();
      await expect(sheet).toHaveAttribute("data-step", "review", { timeout: 60_000 });
    };

    // 1. Review: the canary home's sources and rows, with CR76's starting ticks.
    await openSheet();
    await expect(sheet.locator('[data-slot="import-source-count"][data-source="paradev-v2"]')).toContainText("Paradev");
    await expect(sheet.locator('[data-slot="import-row"]').filter({ hasText: "Launch site" }).first()).toBeVisible();
    for (const badge of ["Deleted", "Archived", "Not tracked by a tool"]) {
      const rows = sheet.locator('[data-slot="import-row"]').filter({ has: page.locator('[data-slot="badge"]', { hasText: badge }) });
      for (const r of await rows.all()) await expect(r, badge).toHaveAttribute("data-ticked", "false");
    }
    // Every bypass preset was skipped, never listed.
    await expect(sheet.locator('[data-slot="import-skip"][data-reason="bypass_flag"] [data-slot="import-skip-count"]')).toHaveText(String(fx.bypassLabels.length));
    for (const label of fx.bypassLabels) await expect(sheet.locator('[data-slot="import-row"]', { hasText: label })).toHaveCount(0);
    const first = await ticked();
    expect(first.length).toBeGreaterThan(0);
    await expect(sheet.locator('[data-slot="import-save"]')).toHaveText(`Save setup (${first.length})`);
    const reviewHtml = await page.content();

    // 2. Save: exactly the ticked rows cross the IPC, and Go stores them.
    await sheet.locator('[data-slot="import-save"]').click();
    await expect(sheet.locator('[data-slot="import-result"]')).toBeVisible({ timeout: 60_000 });
    await expect(sheet.locator('[data-slot="import-created"]')).not.toHaveText("nothing");
    const resultHtml = await page.content();
    let cap = await app.evaluate(() => (globalThis as unknown as { __timp: Captured }).__timp);
    expect(cap.commits).toHaveLength(1);
    expect([...(cap.commits[0]!.rowIds ?? [])].sort()).toEqual([...first].sort());
    expect(cap.answers.filter((a) => a.startsWith("error:"))).toEqual([]);

    const machines = JSON.parse(fs.readFileSync(path.join(userData, "terminals", "machines.json"), "utf8")) as Record<string, { machineId?: string }>;
    const machine = machines[workspace]?.machineId ?? "";
    expect(machine).toMatch(/^[0-9a-f-]{36}$/);
    const local = { ...h, "X-Workspace-ID": workspace, "X-FOS-Operator": op.secret, "X-FOS-Machine-ID": machine };
    const read = async (route: string) => {
      const r = await apiCtx.get(`/api/v1/fos/terminals/${route}`, { headers: local });
      expect(r.status(), `${route}: ${await r.text()}`).toBe(200);
      return r.text();
    };
    const projectsAfterFirst = await read("projects");
    expect(projectsAfterFirst).toContain("Launch site");
    const rowsAfterFirst = JSON.parse(projectsAfterFirst) as unknown[] | { items?: unknown[] };
    const count = (b: unknown[] | { items?: unknown[] }) => (Array.isArray(b) ? b.length : (b.items?.length ?? 0));

    // 3. Save again: idempotent on (machine, source, source id), so the same rows are updated, none added.
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(sheet).toBeHidden();
    await openSheet();
    const second = await ticked();
    expect(second.length).toBe(first.length);
    await sheet.locator('[data-slot="import-save"]').click();
    await expect(sheet.locator('[data-slot="import-result"]')).toBeVisible({ timeout: 60_000 });
    await expect(sheet.locator('[data-slot="import-created"]')).toHaveText("nothing");
    await expect(sheet.locator('[data-slot="import-updated"]')).not.toHaveText("nothing");
    const projectsAfterSecond = await read("projects");
    expect(count(JSON.parse(projectsAfterSecond) as unknown[])).toBe(count(rowsAfterFirst));
    cap = await app.evaluate(() => (globalThis as unknown as { __timp: Captured }).__timp);
    expect([...(cap.commits[1]!.rowIds ?? [])].sort()).toEqual([...second].sort());

    // 3b. CR82: Remove from Terminals on the page (Go archives the row), then
    // the same import again restores it, counted as restored, not added or updated.
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(sheet).toBeHidden();
    const launchRow = page.locator('[data-region="list"] [data-slot="term-project"]', { hasText: "Launch site" });
    await expect(launchRow).toHaveCount(1);
    await page.getByRole("button", { name: "Project actions for Launch site" }).click();
    await page.getByRole("menuitem", { name: "Remove from Terminals" }).click();
    await page.locator('[data-slot="remove-project"]').getByRole("button", { name: "Remove from Terminals" }).click();
    await expect(launchRow).toHaveCount(0);
    expect(await read("projects")).not.toContain("Launch site");
    await openSheet();
    const third = await ticked();
    await sheet.locator('[data-slot="import-save"]').click();
    await expect(sheet.locator('[data-slot="import-result"]')).toBeVisible({ timeout: 60_000 });
    await expect(sheet.locator('[data-slot="import-created"]')).toHaveText("nothing");
    await expect(sheet.locator('[data-slot="import-restored"]')).toHaveText(/^1 project\b/);
    const projectsAfterRestore = await read("projects");
    expect(projectsAfterRestore).toContain("Launch site");
    expect(count(JSON.parse(projectsAfterRestore) as unknown[])).toBe(count(rowsAfterFirst));
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(launchRow).toHaveCount(1);
    cap = await app.evaluate(() => (globalThis as unknown as { __timp: Captured }).__timp);
    expect([...(cap.commits[2]!.rowIds ?? [])].sort()).toEqual([...third].sort());
    expect(cap.answers.filter((a) => a.startsWith("error:"))).toEqual([]);

    // 4. No canary anywhere the import's data went.
    await new Promise((r) => setTimeout(r, 500));
    const everything = JSON.stringify({
      reviewHtml,
      resultHtml,
      finalHtml: await page.content(),
      ipc: cap,
      console: consoleLines,
      go: { projects: projectsAfterSecond, workspaces: await read("workspaces"), presets: await read("presets"), imports: await read("imports"), log: srv.logs },
      main: mainLogs,
    });
    expect(fx.canaries.length).toBeGreaterThan(60);
    expect(everything).not.toContain(fx.canary);
    for (const label of fx.bypassLabels) expect(JSON.stringify(cap.commits) + (await read("presets"))).not.toContain(label);
    // The hostile repo's code never ran, and nothing crashed.
    expect(fs.existsSync(fx.marker)).toBe(false);
    expect(mainLogs.join("")).not.toMatch(/Uncaught|unhandled rejection|FATAL/i);
    await page.evaluate(() => (globalThis as unknown as { fos: { term: { quitCompletely(): Promise<void> } } }).fos.term.quitCompletely()).catch(() => undefined);
  } finally {
    await app?.close().catch(() => undefined);
    stopDaemonAt(socket);
    await apiCtx.dispose();
    await srv.stop();
  }
});
