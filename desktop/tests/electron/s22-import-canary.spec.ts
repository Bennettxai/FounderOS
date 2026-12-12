// S-I-03 (the Electron half), S-I-08 and S-I-09 (S §4 I7, I8, I10): the
// importer and the scripts sheet in the real main process, hidden. HOME is a
// canary home (desktop/tests/fixtures/s22/build.ts) inside main, so the
// import reads it through S's read guard exactly as it would the owner's.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildS22Home, type S22Home } from "../fixtures/s22/build";
import { asSubframe, startS22, term, worktree, type S22App } from "../fixtures/s22/electron";
import { S22_DEMO_WORKSPACE, S22_WORKSPACE } from "../fixtures/s22/stub";

let a: S22App | null = null;
test.afterEach(async () => {
  await a?.close();
  a = null;
});

type Preview = { preview: { sources: { source: string; found: Record<string, number>; skipped: { reason: string }[] }[] }; rows: { id: string }[] };

test("gate: an iframe sender, a non-operator window and a demo workspace can't preview or commit an import", async () => {
  a = await startS22();
  for (const ch of ["fos:import:preview", "fos:import:commit"]) {
    const res = await asSubframe(a.app, ch, { workspace: S22_WORKSPACE, rowIds: [] }, `${a.stub.url}/`);
    expect(res, ch).not.toBe("ran");
    expect(res, ch).not.toBe("no handler");
  }
  await a.page.evaluate((ws) => localStorage.setItem("fos-workspace-id", ws), S22_DEMO_WORKSPACE);
  for (const fn of ["import.preview", "import.commit"]) {
    const r = await term(a.page, fn, fn === "import.commit" ? [[]] : []);
    expect(r.ok, fn).toBe(false);
  }
  a.stub.state.operator = false;
  await a.page.evaluate(() => localStorage.setItem("fos-workspace-id", "6f1c2c4e-1d2b-4b7a-9a8e-0c1d2e3f4a5e"));
  for (const fn of ["import.preview", "import.commit"]) {
    const r = await term(a.page, fn, fn === "import.commit" ? [[]] : []);
    expect(r.ok, fn).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/operator/i);
  }
  // Nothing reached the import route.
  expect(a.stub.requests.filter((r) => r.path.startsWith("/api/v1/fos/terminals/import"))).toEqual([]);
});

test("scripts need a confirmed hash: no approval, or one for another SHA-256, runs nothing", async () => {
  a = await startS22();
  const repo = path.join(a.home, "code", "app");
  const marker = path.join(a.home, "S22-SCRIPT-RAN");
  fs.mkdirSync(path.join(repo, ".paradev"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".paradev", "config.json"), JSON.stringify({ setup: [`echo ran >> '${marker}'`] }));
  const wt = worktree(a.home, "scripts");
  const projectId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  a.stub.state.projects = [{ id: projectId, name: "App", repo_path: repo, default_branch: "main" }];
  a.stub.state.workspaces = [{ id: workspaceId, project_id: projectId, kind: "worktree", path: wt, name: "scripts", branch: "scripts" }];
  const pv = await term<{ sha256: string; approved: boolean }>(a.page, "scripts.preview", [projectId]);
  expect(pv, JSON.stringify(pv)).toMatchObject({ ok: true });
  const sha = pv.ok ? pv.value.sha256 : "";
  expect(sha).toMatch(/^[0-9a-f]{64}$/);
  const sessions = async () => ((await term<unknown[]>(a!.page, "list")) as { ok: true; value: unknown[] }).value.length;
  const before = await sessions();
  for (const approval of [undefined, "0".repeat(64), crypto.createHash("sha256").update("other").digest("hex")]) {
    a.stub.state.approvals = approval ? { [projectId]: approval } : {};
    const r = await term<{ ok: boolean; reason?: string }>(a.page, "scripts.run", [workspaceId, "setup"]);
    const refused = !r.ok || r.value.ok === false;
    expect(refused, `${approval ?? "no approval"}: ${JSON.stringify(r)}`).toBe(true);
    if (r.ok) expect(r.value.reason).toBe("not_approved");
  }
  await new Promise((x) => setTimeout(x, 1500));
  expect(fs.existsSync(marker)).toBe(false);
  expect(await sessions()).toBe(before);
  // With the approval for exactly these commands, it runs (the test can see a run).
  a.stub.state.approvals = { [projectId]: sha };
  const ok = await term<{ ok: boolean; sessionId?: string }>(a.page, "scripts.run", [workspaceId, "setup"]);
  expect(ok.ok && ok.value.ok, JSON.stringify(ok)).toBe(true);
  await expect.poll(() => fs.existsSync(marker), { timeout: 15_000 }).toBe(true);
});

test("canary: a full import in the real main process leaves no canary in IPC answers, server requests, main's output or crash output", async () => {
  test.setTimeout(120_000);
  const fx: S22Home = buildS22Home();
  a = await startS22({ home: fx.home });
  const preview = await term<Preview>(a.page, "import.preview", []);
  expect(preview, JSON.stringify(preview).slice(0, 400)).toMatchObject({ ok: true });
  const p = (preview as { ok: true; value: Preview }).value;
  const v2 = p.preview.sources.find((s) => s.source === "paradev-v2")!;
  expect(v2.found.projects).toBeGreaterThanOrEqual(2);
  expect(v2.skipped.filter((s) => s.reason === "bypass_flag").length).toBe(fx.bypassLabels.length);
  const commit = await term(a.page, "import.commit", [p.rows.map((r) => r.id)]);
  expect(commit, JSON.stringify(commit)).toMatchObject({ ok: true });
  const posted = a.stub.requests.filter((r) => r.path === "/api/v1/fos/terminals/import" && r.method === "POST");
  expect(posted.length).toBe(1);
  expect(posted[0]!.body).toContain("Launch site");
  await new Promise((x) => setTimeout(x, 500));
  const everything = JSON.stringify({
    preview: p,
    commit,
    requests: a.stub.requests.map((r) => ({ path: r.path, headers: r.headers, body: r.body })),
    log: a.stub.log,
    main: a.logs,
  });
  expect(everything).not.toContain(fx.canary);
  // No bypass preset and no secret-shaped path went to the server.
  for (const label of fx.bypassLabels) expect(posted[0]!.body).not.toContain(label);
  // The hostile repo's code never ran.
  expect(fs.existsSync(fx.marker)).toBe(false);
  // No crash: main is alive, and nothing crashed into its output.
  expect(await a.app.evaluate(() => process.pid)).toBeGreaterThan(0);
  expect(a.logs.join("")).not.toMatch(/Uncaught|unhandled rejection|FATAL/i);
});
