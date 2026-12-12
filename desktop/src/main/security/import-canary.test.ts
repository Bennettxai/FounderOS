// S-I-03 to S-I-07 (S §4 I3 to I6, I10): the importer's secret canary, run
// through S's read guard and S's bypass list exactly as Electron main wires
// them. A canary home (desktop/tests/fixtures/s22/build.ts) puts a unique
// string in every never-read file, folder, name, field and column; after a
// full preview and commit through the IPC, no canary is in the preview, the
// IPC answers, the request body, the logs, the telemetry or any error, and
// the guard's audit lists no never-read path. The Electron half, with Go's
// rows and the server log, is desktop/tests/electron/s22-import-canary.spec.ts.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { buildS22Home } from "../../../tests/fixtures/s22/build";
import { buildFixtureHome } from "../../../tests/fixtures/import-homes/build";
import { execMinimal } from "../../../tests/fixtures/import-homes/exec";
import type { SenderEventLike, TrustedIpc } from "../ipc/sender";
import { runGit } from "../terminals/git";
import { IMPORT_COMMIT, IMPORT_PREVIEW, registerImportIpc } from "../terminals/importer/ipc";
import { buildPreview } from "../terminals/importer/preview";
import { isBypassFlag } from "./bypass-flags";
import { createReadGuard, neverReadReason } from "./read-guard";

const MACHINE = "0193a1b2-c3d4-7e5f-8a6b-0000000000aa";
const WS = "0193a1b2-c3d4-7e5f-8a6b-0000000000ff";

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

async function fullRun() {
  const fx = buildS22Home();
  const logs: string[] = [];
  const posted: unknown[] = [];
  const telemetry: unknown[] = [];
  const errors: string[] = [];
  const con = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const k of Object.keys(con) as (keyof typeof con)[]) console[k] = (...a: unknown[]) => void logs.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : String(x))).join(" "));
  const guard = createReadGuard({ home: fx.home });
  const handlers = new Map<string, (e: SenderEventLike, ...a: unknown[]) => unknown>();
  const ipc: TrustedIpc = { handle: (c, h) => void handlers.set(c, h), on: () => {} };
  registerImportIpc(ipc, {
    isOperator: async () => true,
    guard: () => guard,
    isBypassFlag: () => isBypassFlag,
    machineId: async () => MACHINE,
    home: () => fx.home,
    git: runGit,
    exec: execMinimal(fx.home),
    sources: () => ["paradev", "orca", "detector"],
    post: async (_w, _p, body) => {
      posted.push(JSON.parse(JSON.stringify(body)));
      return { status: 200, json: { created: { projects: 3 }, updated: {}, skipped: [] } };
    },
    telemetry: (e, c) => void telemetry.push([e, c]),
  });
  const ev: SenderEventLike = { sender: { id: 1, mainFrame: {} } as never, senderFrame: { url: "app://x" } };
  let answer: { preview: { sources: { source: string; skipped: { reason: string }[] }[] }; rows: { id: string; label?: string }[] } | null = null;
  let committed: unknown = null;
  try {
    answer = (await handlers.get(IMPORT_PREVIEW)!(ev, { workspace: WS })) as typeof answer;
    committed = await handlers.get(IMPORT_COMMIT)!(ev, { workspace: WS, rowIds: answer!.rows.map((r) => r.id) });
  } catch (e) {
    errors.push(`${(e as Error).message}\n${(e as Error).stack}`);
  } finally {
    Object.assign(console, con);
  }
  return { fx, guard, logs, posted, telemetry, errors, answer: answer!, committed };
}

const run = fullRun();

test("a full import leaves no canary in the preview, IPC answers, request body, logs, telemetry or errors", async () => {
  const r = await run;
  assert.deepEqual(r.errors, []);
  assert.ok(r.fx.canaries.length > 60, `only ${r.fx.canaries.length} canaries`);
  const blob = JSON.stringify({ answer: r.answer, posted: r.posted, telemetry: r.telemetry, logs: r.logs, committed: r.committed, errors: r.errors });
  assert.doesNotMatch(blob, new RegExp(r.fx.canary));
  // The import did find the real rows around the canaries.
  assert.match(JSON.stringify(r.answer), /Launch site/);
  assert.ok((r.posted[0] as { projects: unknown[] }).projects.length >= 3);
});

test("the guard's audit opened, listed and was asked for no never-read path", async () => {
  const { fx, guard } = await run;
  const never = new Set(fx.neverRead.map(real));
  const a = guard.audit();
  assert.ok(a.opens.length > 0);
  for (const o of a.opens) {
    assert.ok(!never.has(o.path), `opened ${o.path}`);
    assert.equal(neverReadReason(path.relative(fx.home, o.path)), null, o.path);
    assert.match(o.flags, /^(r|ro)$/);
  }
  for (const l of a.listed) assert.equal(neverReadReason(path.relative(fx.home, l)), null, `listed ${l}`);
  // Every open is on the allowlist: nothing was refused as not_allowed or never_read, so the importer never asked.
  assert.deepEqual(a.refused.filter((x) => x.reason === "never_read" || x.reason === "not_allowed"), []);
});

test("every never-read file keeps its bytes and mtime", async () => {
  const { fx } = await run;
  // Built before the run; compare against a second build's shape is pointless, so hash now and after another preview.
  const snap = () => fx.neverRead.map((p) => `${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}:${fs.statSync(p).mtimeMs}`);
  const before = snap();
  await buildPreview({ guard: createReadGuard({ home: fx.home }), git: runGit, home: fx.home, machineId: MACHINE, isBypassFlag, exec: execMinimal(fx.home) });
  assert.deepEqual(snap(), before);
});

test("corrupt json: a canary next to the error offset gives parse_error and appears nowhere", async () => {
  const fx = buildFixtureHome({ cli: "none" });
  const canary = `${fx.canary}_corrupt`;
  const data = path.join(fx.home, "Library", "Application Support", "Orca", "profiles", "prof1", "orca-data.json");
  const variants = [
    `{"repos":[{"id":"r1","path":"${canary}" ]]}`,
    `{"repos":[],"settings":{"opencodeSessionCookie":"${canary}",,}}`,
    `{"repos":[{"id":"${canary}`,
    `{"repos":[{"id":"r1","displayName":${canary}}]}`,
  ];
  for (const v of variants) {
    fs.writeFileSync(data, v);
    const logs: string[] = [];
    const con = { log: console.log, warn: console.warn, error: console.error };
    for (const k of Object.keys(con) as (keyof typeof con)[]) console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    let p;
    try {
      p = await buildPreview({ guard: createReadGuard({ home: fx.home }), git: runGit, home: fx.home, machineId: MACHINE, isBypassFlag, exec: execMinimal(fx.home), sources: ["orca"] });
    } finally {
      Object.assign(console, con);
    }
    const orca = p.preview.sources.find((s) => s.source === "orca");
    assert.ok(orca?.skipped.some((s) => s.reason === "parse_error"), v);
    assert.doesNotMatch(JSON.stringify({ p, logs }), new RegExp(fx.canary), v);
  }
});

test("sqlite: a host.db with a live WAL keeps its database and -wal bytes; -shm changes only in its read marks", async () => {
  const fx = buildFixtureHome({ cli: "none" });
  const dbPath = path.join(fx.home, ".paradev", "host", "org1", "host.db");
  const w = new DatabaseSync(dbPath);
  w.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
  w.prepare("UPDATE projects SET name = ? WHERE id = ?").run("Launch site live", "proj_launch");
  const files = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`];
  assert.ok(files.every((f) => fs.existsSync(f)), "the WAL is live");
  const read = () => files.map((f) => fs.readFileSync(f));
  const before = read();
  const mtimes = files.map((f) => fs.statSync(f).mtimeMs);
  const guard = createReadGuard({ home: fx.home });
  const p = await buildPreview({ guard, git: runGit, home: fx.home, machineId: MACHINE, isBypassFlag, exec: execMinimal(fx.home), sources: ["paradev"] });
  const after = read();
  // The row still in the WAL was read, so the WAL wasn't skipped.
  assert.match(JSON.stringify(p.records), /Launch site live/);
  assert.ok(before[0].equals(after[0]), "host.db changed");
  assert.ok(before[1].equals(after[1]), "host.db-wal changed (a checkpoint or a write)");
  // The wal-index: a reader writes only its read mark (WalCkptInfo.aReadMark, bytes 100 to 119).
  const shmA = Buffer.from(before[2]);
  const shmB = Buffer.from(after[2]);
  shmA.fill(0, 100, 120);
  shmB.fill(0, 100, 120);
  assert.ok(shmA.equals(shmB), "host.db-shm changed outside its read marks");
  assert.deepEqual(files.map((f) => fs.statSync(f).mtimeMs), mtimes);
  // Opened read-only only.
  assert.ok(guard.audit().opens.filter((o) => o.how === "sqlite").every((o) => o.flags === "ro"));
  w.close();
});

test("git: a repo whose fsmonitor and hooks write a marker runs none of them", async () => {
  const { fx } = await run;
  const s22 = fx as typeof fx & { marker: string };
  assert.equal(fs.existsSync(s22.marker), false);
  // And the same repo, through the importer's git, on every command it runs.
  for (const args of [["worktree", "list", "--porcelain"], ["rev-parse", "--show-toplevel"], ["status", "--porcelain"]]) {
    await runGit(args, { cwd: (fx as unknown as { hostile: string }).hostile, home: fx.home });
  }
  assert.equal(fs.existsSync(s22.marker), false);
});

test("paths and presets: an out-of-home link, a missing path and a non-worktree are skipped; every bypass preset is skipped with bypass_flag", async () => {
  const { fx, answer, posted } = await run;
  const v2 = answer.preview.sources.find((s) => s.source === "paradev-v2")!;
  const reasons = v2.skipped.map((s) => s.reason);
  for (const r of ["outside_home", "not_git", "bypass_flag"]) assert.ok(reasons.includes(r), `no ${r} in ${reasons.join(",")}`);
  const s22 = fx as typeof fx & { bypassLabels: string[] };
  assert.equal(reasons.filter((r) => r === "bypass_flag").length, s22.bypassLabels.length);
  const body = JSON.stringify(posted);
  for (const label of s22.bypassLabels) assert.ok(!body.includes(label), `${label} was sent`);
  assert.ok(!body.includes("out-link") && !body.includes("nowhere") && !body.includes("plain-folder"));
});
