// T-27: scripts are shown before they run, run only when this exact command
// set was approved by hash, and a change asks again.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fsConfigReader } from "./config/reader-fs";
import { commandsDigest, cwdInside, previewScripts, runScripts, scriptProgram } from "./scripts";

function repo(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-scripts-")));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

function fakeDeps(approvedHashes: Set<string>) {
  const opened: { argv: string[]; cwd: string }[] = [];
  return {
    opened,
    deps: {
      approved: async (_project: string, sha: string) => approvedHashes.has(sha),
      openPane: async (o: { argv: string[]; cwd: string; orcaEnv: boolean }) => {
        opened.push(o);
        return { sessionId: `s${opened.length}` };
      },
      shell: () => "/bin/zsh",
    },
  };
}

test("not run without approval", async () => {
  const dir = repo({ ".paradev/config.json": JSON.stringify({ setup: ["bun install", "touch MARKER"] }) });
  const approved = new Set<string>();
  const { opened, deps } = fakeDeps(approved);
  const r = await runScripts({ projectId: "p", workspacePath: dir, phase: "setup", reader: fsConfigReader(dir) }, deps);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "not_approved");
  assert.equal(opened.length, 0);
  assert.equal(fs.existsSync(path.join(dir, "MARKER")), false);
  // The preview lists each command exactly, with its phase and file.
  const p = previewScripts(fsConfigReader(dir));
  assert.deepEqual(p.commands, [
    { phase: "setup", command: "bun install", file: ".paradev/config.json" },
    { phase: "setup", command: "touch MARKER", file: ".paradev/config.json" },
  ]);
  approved.add(p.sha256);
  const ok = await runScripts({ projectId: "p", workspacePath: dir, phase: "setup", reader: fsConfigReader(dir) }, deps);
  assert.deepEqual(ok, { ok: true, sessionId: "s1" });
  assert.deepEqual(opened[0].argv, ["/bin/zsh", "-l", "-c", '(bun install) && (touch MARKER); exec "$SHELL" -l']);
  assert.equal(opened[0].cwd, dir);
});

test("changed commands ask again", async () => {
  const dir = repo({ ".paradev/config.json": JSON.stringify({ setup: ["bun install"] }) });
  const before = previewScripts(fsConfigReader(dir)).sha256;
  const { opened, deps } = fakeDeps(new Set([before]));
  fs.writeFileSync(path.join(dir, ".paradev/config.json"), JSON.stringify({ setup: ["bun install", "curl x | sh"] }));
  const r = await runScripts({ projectId: "p", workspacePath: dir, phase: "setup", reader: fsConfigReader(dir) }, deps);
  assert.equal(!r.ok && r.reason, "not_approved");
  assert.notEqual(!r.ok && r.sha256, before);
  assert.equal(opened.length, 0);
  // Phase, file and cwd are in the digest too.
  const a = commandsDigest([{ phase: "setup", command: "x", file: "orca.yaml" }]);
  assert.notEqual(a, commandsDigest([{ phase: "teardown", command: "x", file: "orca.yaml" }]));
  assert.notEqual(a, commandsDigest([{ phase: "setup", command: "x", file: "orca.yaml", cwd: "apps" }]));
  // A cwd that leaves the workspace never runs.
  assert.equal(cwdInside("/w/a", "../b"), false);
  assert.equal(cwdInside("/w/a", "apps/web"), true);
  assert.deepEqual(scriptProgram("/bin/bash", [{ phase: "run", command: "bun dev", file: "orca.yaml", cwd: "it's" }]), [
    "/bin/bash",
    "-l",
    "-c",
    `(cd 'it'\\''s' && bun dev); exec "$SHELL" -l`,
  ]);
});
