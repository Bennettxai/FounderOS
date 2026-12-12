// T-45: every path realpaths inside home, exists and is a git worktree or
// the repo itself; detached worktrees are skipped; deleted projects and
// archived workspaces are found and left unchecked.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { buildFixtureHome } from "../../../../tests/fixtures/import-homes/build";
import { found, previewFixture } from "./testing";

test("symlink out of home skipped", async () => {
  const fx = buildFixtureHome({ cli: "none" });
  // A project whose repo_path is a symlink in home pointing outside it.
  const link = path.join(fx.home, "code", "sneaky");
  fs.symlinkSync(path.join(fx.outside, "elsewhere"), link);
  const db = new DatabaseSync(path.join(fx.home, ".paradev", "host", "org1", "host.db"));
  db.prepare("INSERT INTO projects (id, repo_path, name) VALUES ('proj_sneaky', ?, 'Sneaky')").run(link);
  // And a plain folder that isn't a repo.
  fs.mkdirSync(path.join(fx.home, "code", "plain"), { recursive: true });
  db.prepare("INSERT INTO projects (id, repo_path, name) VALUES ('proj_plain', ?, 'Plain')").run(path.join(fx.home, "code", "plain"));
  db.close();
  const { p } = await previewFixture({ home: fx });
  const skipped = found(p, "paradev-v2")?.skipped ?? [];
  assert.equal(skipped.filter((r) => r === "outside_home").length, 2); // Elsewhere and Sneaky
  assert.ok(skipped.includes("not_git"));
  assert.equal(p.records.projects.some((r) => r.name === "Sneaky" || r.name === "Plain" || r.name === "Elsewhere"), false);
  assert.ok(p.records.projects.every((r) => r.repo_path.startsWith(fx.home + path.sep)));
  assert.ok(p.records.workspaces.every((w) => w.path.startsWith(fx.home + path.sep)));
});

test("detached skipped", async () => {
  const { p } = await previewFixture({ cli: "none" });
  assert.ok(p.records.workspaces.every((w) => !w.path.endsWith("detached") && !w.path.endsWith("loose")));
  assert.deepEqual(found(p, "disk")?.skipped, ["detached", "detached"]);
});

test("deleted unchecked", async () => {
  const { p } = await previewFixture({ cli: "none" });
  const old = p.rows.find((r) => r.kind === "project" && r.label === "Old thing");
  assert.deepEqual({ checked: old?.checked, reason: old?.reason }, { checked: false, reason: "deleted" });
  const archived = p.rows.find((r) => r.kind === "workspace" && r.label === "old");
  assert.deepEqual({ checked: archived?.checked, reason: archived?.reason }, { checked: false, reason: "archived" });
  // CR76: worktrees only the disk source found start unticked, marked untracked.
  const disk = p.rows.filter((r) => r.kind === "workspace" && r.source === "disk");
  assert.ok(disk.length > 0);
  assert.ok(disk.every((r) => !r.checked && r.untracked === true && r.reason === undefined));
  // Everything else starts ticked, the detector's worktrees included.
  assert.ok(p.rows.some((r) => r.source === "detector" && r.kind === "workspace" && r.checked));
  assert.ok(p.rows.filter((r) => r !== old && r !== archived && !disk.includes(r)).every((r) => r.checked));
});
