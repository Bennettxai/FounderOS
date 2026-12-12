// T-44: the secret-file canary. A fixture home puts a unique canary in every
// never-read file and field; after a full preview and commit, no
// never-read file was opened, nothing was opened for writing, and no canary
// appears in the preview, the IPC answer, the request body, the rows, the
// logs or the telemetry. The same holds in a fresh process with an open hook.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildFixtureHome } from "../../../../tests/fixtures/import-homes/build";
import { recordingGuard } from "../../../../tests/fixtures/import-homes/guard";
import { execMinimal } from "../../../../tests/fixtures/import-homes/exec";
import type { SenderEventLike, TrustedIpc } from "../../ipc/sender";
import { neverReadReason } from "../../security/read-guard";
import { runGit } from "../git";
import { fakeIsBypassFlag } from "../harness/testing";
import { IMPORT_COMMIT, IMPORT_PREVIEW, registerImportIpc } from "./ipc";
import { MACHINE } from "./testing";

const WS = "0193a1b2-c3d4-7e5f-8a6b-0000000000ff";

type Opened = { path: string; flags: string };

// Runs preview and commit through the IPC with fs hooked and console captured.
async function fullRun() {
  const fx = buildFixtureHome();
  const opened: Opened[] = [];
  const logs: string[] = [];
  const posted: unknown[] = [];
  const telemetry: unknown[] = [];
  const realOpenSync = fs.openSync;
  const realReadFileSync = fs.readFileSync;
  const con = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  (fs as { openSync: unknown }).openSync = (p: fs.PathLike, flags?: unknown, ...rest: unknown[]) => {
    opened.push({ path: String(p), flags: String(flags ?? "r") });
    return (realOpenSync as (...a: unknown[]) => number)(p, flags, ...rest);
  };
  (fs as { readFileSync: unknown }).readFileSync = (p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (typeof p !== "number") opened.push({ path: String(p), flags: "r" });
    return (realReadFileSync as (...a: unknown[]) => unknown)(p, ...rest);
  };
  for (const k of Object.keys(con) as (keyof typeof con)[]) console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  const guard = recordingGuard(fx.home);
  const handlers = new Map<string, (e: SenderEventLike, ...a: unknown[]) => unknown>();
  const ipc: TrustedIpc = { handle: (c, h) => void handlers.set(c, h), on: () => {} };
  registerImportIpc(ipc, {
    isOperator: async () => true,
    guard: () => guard,
    isBypassFlag: () => fakeIsBypassFlag,
    machineId: async () => MACHINE,
    home: () => fx.home,
    git: runGit,
    exec: execMinimal(fx.home),
    sources: () => ["paradev", "orca", "detector"],
    post: async (_w, _p, body) => {
      posted.push(body);
      return { status: 200, json: { created: { projects: 3 }, updated: {}, skipped: [] } };
    },
    telemetry: (e, c) => void telemetry.push([e, c]),
  });
  const ev: SenderEventLike = { sender: { id: 1, mainFrame: {} } as never, senderFrame: { url: "app://x" } };
  let answer: { rows: { id: string }[] };
  let committed: unknown;
  try {
    answer = (await handlers.get(IMPORT_PREVIEW)!(ev, { workspace: WS })) as { rows: { id: string }[] };
    committed = await handlers.get(IMPORT_COMMIT)!(ev, { workspace: WS, rowIds: answer.rows.map((r) => r.id) });
  } finally {
    (fs as { openSync: unknown }).openSync = realOpenSync;
    (fs as { readFileSync: unknown }).readFileSync = realReadFileSync;
    Object.assign(console, con);
  }
  return { fx, opened: [...opened, ...guard.opens.map((o) => ({ path: o.path, flags: o.flags }))], logs, posted, telemetry, answer: answer!, committed, guard };
}

const run = fullRun();

test("no never-read file opened", async () => {
  const { fx, opened, guard } = await run;
  const never = new Set(fx.neverRead.map((p) => fs.realpathSync(p)));
  const hits = opened.filter((o) => never.has(o.path) || never.has(safeReal(o.path)));
  assert.deepEqual(hits, []);
  // Nor any file in a never-read folder, nor any file the guard wasn't asked
  // through: every open is the guard's, on its allowlist.
  // S's own matcher decides, so this file keeps no copy of the list (S-I-11).
  for (const o of guard.opens) assert.equal(neverReadReason(path.relative(fx.home, safeReal(o.path))), null, o.path);
  // The guard was asked for nothing on the never-read list either.
  for (const p of guard.touched) assert.ok(!never.has(safeReal(p)), `asked about ${p}`);
});

function safeReal(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

test("no open with a write flag", async () => {
  const { opened } = await run;
  assert.ok(opened.length > 0);
  for (const o of opened) assert.match(o.flags, /^(r|ro|0)$/, `${o.path} opened with ${o.flags}`);
});

test("canary absent from preview, IPC, request bodies, rows, logs and telemetry", async () => {
  const { fx, logs, posted, telemetry, answer, committed } = await run;
  const blob = JSON.stringify({ answer, posted, telemetry, logs, committed });
  assert.doesNotMatch(blob, new RegExp(fx.canary));
  // The import did pick up the real rows around the canaries.
  assert.match(JSON.stringify(answer), /Launch site/);
  assert.ok((posted[0] as { projects: unknown[] }).projects.length >= 3);
});

test("holds in a fresh process with the open hook", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-canary-run-"));
  const log = path.join(dir, "opens.json");
  const desktop = path.resolve(__dirname, "../../../..");
  const out = execFileSync(
    process.execPath,
    ["--require", path.join(desktop, "tests/fixtures/import-homes/open-hook.cjs"), "--import", "tsx", path.join(desktop, "tests/fixtures/import-homes/canary-child.ts")],
    { cwd: desktop, env: { ...process.env, FOS_OPEN_LOG: log, NODE_NO_WARNINGS: "1" }, encoding: "utf8", maxBuffer: 64 << 20 },
  );
  const last = out.trim().split("\n").pop() as string;
  const r = JSON.parse(last) as { mark: number; home: string; canary: string; neverRead: string[]; guardOpens: Opened[]; preview: unknown };
  assert.ok(r.mark >= 0, "the open hook didn't load");
  // Entries before the mark are the fixture being built; after it, the import.
  const opens = (JSON.parse(fs.readFileSync(log, "utf8")) as Opened[]).slice(r.mark);
  assert.ok(opens.length > 0);
  const never = new Set(r.neverRead);
  assert.deepEqual(opens.filter((o) => never.has(o.path)), []);
  assert.deepEqual(opens.filter((o) => o.path.startsWith(r.home) && !/^(r|0)$/.test(o.flags)), []);
  assert.deepEqual(r.guardOpens.filter((o) => never.has(o.path)), []);
  assert.doesNotMatch(JSON.stringify(r.preview), new RegExp(r.canary));
});
