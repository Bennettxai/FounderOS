// T-41: the import IPC refuses anyone but the operator, and the renderer
// gets a preview of plain data, never a file handle; commit sends row ids
// and main builds the K10 body.

import assert from "node:assert/strict";
import test from "node:test";
import { recordingGuard } from "../../../../tests/fixtures/import-homes/guard";
import { execMinimal } from "../../../../tests/fixtures/import-homes/exec";
import { buildFixtureHome } from "../../../../tests/fixtures/import-homes/build";
import type { SenderEventLike, TrustedIpc } from "../../ipc/sender";
import { runGit } from "../git";
import { fakeIsBypassFlag } from "../harness/testing";
import { GUARD_MISSING } from "./guard";
import { IMPORT_COMMIT, IMPORT_PREVIEW, NOT_OPERATOR, importSources, registerImportIpc, type ImportIpcDeps } from "./ipc";
import { MACHINE } from "./testing";

const WS = "0193a1b2-c3d4-7e5f-8a6b-0000000000ff";

function fakeIpc() {
  const handlers = new Map<string, (e: SenderEventLike, ...a: unknown[]) => unknown>();
  const ipc: TrustedIpc = { handle: (c, h) => void handlers.set(c, h), on: () => {} };
  const call = (channel: string, event: SenderEventLike, arg: unknown) => Promise.resolve(handlers.get(channel)!(event, arg));
  return { ipc, call };
}

const event = (id: number): SenderEventLike => ({ sender: { id, mainFrame: {} } as never, senderFrame: { url: "app://x" } });

function deps(home: string, over: Partial<ImportIpcDeps> = {}) {
  const posted: unknown[] = [];
  const telemetry: unknown[] = [];
  const guard = recordingGuard(home);
  const d: ImportIpcDeps = {
    isOperator: async (e) => (e.sender as unknown as { id: number }).id === 1,
    guard: () => guard,
    isBypassFlag: () => fakeIsBypassFlag,
    machineId: async () => MACHINE,
    home: () => home,
    git: runGit,
    exec: execMinimal(home),
    sources: () => importSources(undefined),
    post: async (_w, _p, body) => {
      posted.push(body);
      return { status: 200, json: { created: { projects: 1 }, updated: {}, restored: { projects: 1, workspaces: 2 }, skipped: [] } };
    },
    telemetry: (_e, c) => void telemetry.push(c),
    ...over,
  };
  return { d, posted, telemetry, guard };
}

test("refuses non-operator", async () => {
  const fx = buildFixtureHome({ cli: "none" });
  const { ipc, call } = fakeIpc();
  const { d, guard, posted } = deps(fx.home);
  registerImportIpc(ipc, d);
  await assert.rejects(call(IMPORT_PREVIEW, event(2), { workspace: WS }), new RegExp(NOT_OPERATOR.slice(0, 30)));
  await assert.rejects(call(IMPORT_PREVIEW, event(1), {}), new RegExp(NOT_OPERATOR.slice(0, 30)));
  await assert.rejects(call(IMPORT_COMMIT, event(2), { workspace: WS, rowIds: [] }), new RegExp(NOT_OPERATOR.slice(0, 30)));
  assert.equal(guard.touched.length, 0, "a refused call touched the disk");
  assert.equal(posted.length, 0);
  // Without S's guard the importer doesn't run at all.
  const { ipc: ipc2, call: call2 } = fakeIpc();
  registerImportIpc(ipc2, deps(fx.home, { guard: () => null }).d);
  await assert.rejects(call2(IMPORT_PREVIEW, event(1), { workspace: WS }), new RegExp(GUARD_MISSING.slice(0, 30)));
  assert.deepEqual(importSources("orca, detector"), ["orca", "detector"]);
});

test("renderer gets a preview, never a file handle", async () => {
  const fx = buildFixtureHome({ cli: "none" });
  const { ipc, call } = fakeIpc();
  const { d, posted, telemetry } = deps(fx.home);
  registerImportIpc(ipc, d);
  const answer = (await call(IMPORT_PREVIEW, event(1), { workspace: WS })) as { preview: unknown; rows: { id: string; checked: boolean }[] };
  // Plain JSON: it survives a structured clone unchanged and holds no
  // function, buffer, handle or database.
  assert.deepEqual(structuredClone(answer), answer);
  const walk = (v: unknown): void => {
    if (v === null || ["string", "number", "boolean"].includes(typeof v)) return;
    assert.ok(Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype, `non-plain value ${Object.prototype.toString.call(v)}`);
    for (const x of Object.values(v as object)) walk(x);
  };
  walk(answer);
  assert.deepEqual(Object.keys(answer).sort(), ["preview", "rows"]);
  // Commit sends row ids; main builds the body from its own records.
  const ticked = answer.rows.filter((r) => r.checked).map((r) => r.id);
  const res = await call(IMPORT_COMMIT, event(1), { workspace: WS, rowIds: ticked });
  assert.deepEqual(res, { created: { projects: 1 }, updated: {}, restored: { projects: 1, workspaces: 2 }, skipped: 0 });
  const body = posted[0] as { machine_id: string; projects: unknown[]; workspaces: { project_id: string }[] };
  assert.equal(body.machine_id, MACHINE);
  const projectIds = new Set((body.projects as { id: string }[]).map((p) => p.id));
  assert.ok(body.workspaces.every((w) => projectIds.has(w.project_id)), "a workspace without its project");
  // Unknown ids, or a commit from another window, are refused.
  await call(IMPORT_PREVIEW, event(1), { workspace: WS });
  await assert.rejects(call(IMPORT_COMMIT, event(1), { workspace: WS, rowIds: ["0193a1b2-c3d4-7e5f-8a6b-000000000000"] }));
  // Telemetry: counts only.
  const t = JSON.stringify(telemetry);
  assert.doesNotMatch(t, /\/|Launch|Docs|claude/);
});
