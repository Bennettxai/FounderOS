// T-42: the 8 sources in order against a fixture home.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { buildFixtureHome } from "../../../../tests/fixtures/import-homes/build";
import { found, previewFixture } from "./testing";

const fxShared = buildFixtureHome();
const shared = previewFixture({ home: fxShared });

test("paradev cli", async () => {
  const { p, fx } = await shared;
  // The CLI's projects and workspaces share Paradev's ids with host.db, so
  // they dedupe; its JSON gives no paths, so host.db's are used.
  assert.equal(p.records.projects.filter((r) => r.source_id === "proj_launch").length, 1);
  assert.equal(p.layouts, 0); // panes list needs Paradev's app; the fake refuses
  // A failing CLI is skipped with cli_unavailable and host.db still runs.
  const failed = await previewFixture({ cli: "fail" });
  assert.ok(found(failed.p, "paradev-v2")?.skipped.includes("cli_unavailable"));
  assert.ok(failed.p.records.projects.some((r) => r.source_id === "proj_launch"));
  void fx;
});

test("host.db", async () => {
  const { p, fx } = await shared;
  const pv2 = found(p, "paradev-v2");
  assert.deepEqual(pv2, {
    projects: 3, // launch, old (deleted), elsewhere (outside home); the Sessions holder isn't counted
    workspaces: 5, // hero, main, old (archived), gone (missing), the session
    presets: 2,
    skipped: ["archived", "bypass_flag", "deleted", "not_git", "outside_home"],
  });
  const launch = p.records.projects.find((r) => r.source_id === "proj_launch");
  assert.deepEqual(
    { name: launch?.name, path: launch?.repo_path, remote: launch?.remote_url, color: launch?.color },
    { name: "Launch site", path: fx.repos.launch, remote: "https://github.com/acme/launch-site", color: "#ff5500" },
  );
  const sessions = p.records.projects.find((r) => r.name === "Sessions");
  assert.ok(sessions);
  assert.equal(p.records.workspaces.find((w) => w.source_id === "ws_session")?.project_id, sessions?.id);
  assert.deepEqual(
    p.records.workspaces.filter((w) => w.source === "paradev-v2").map((w) => [w.source_id, w.kind, w.branch, w.archived]).sort(),
    [["ws_hero", "worktree", "hero", false], ["ws_main", "local", "main", false], ["ws_old", "worktree", "old", true], ["ws_session", "session", "main", false]],
  );
  // The deleted project and the archived workspace are listed, unchecked.
  const unchecked = p.rows.filter((r) => !r.checked && !r.untracked).map((r) => [r.kind, r.reason]);
  assert.deepEqual(unchecked.sort(), [["project", "deleted"], ["workspace", "archived"]]);
  // The Codex config with a bypass flag never became a preset; Claude Code did, without its env.
  assert.deepEqual(p.records.presets.map((x) => [x.label, x.command, x.resume_args, x.fork_args]), [["Claude Code", "claude", ["--resume"], ["--fork-session"]]]);
});

test("local.db", async () => {
  const { p, fx } = await shared;
  assert.deepEqual(found(p, "paradev-v1"), { projects: 1, workspaces: 1, presets: 0, skipped: [] });
  const app = p.records.projects.find((r) => r.source === "paradev-v1");
  assert.equal(app?.repo_path, fx.repos.app);
  assert.equal(app?.default_branch, "main");
});

test("app-state tabs", async () => {
  const { guard, fx } = await shared;
  // Read through the picker, tabsState only (empty here, as on current installs).
  assert.ok(guard.opens.some((o) => o.path === path.join(fx.home, ".paradev", "app-state.json")));
});

test("orca", async () => {
  const { p, fx } = await shared;
  assert.deepEqual(found(p, "orca"), { projects: 1, workspaces: 1, presets: 0, skipped: [] });
  const docs = p.records.projects.find((r) => r.source === "orca");
  assert.deepEqual({ id: docs?.source_id, name: docs?.name, path: docs?.repo_path }, { id: "r1", name: "Docs", path: fx.repos.docs });
  const ws = p.records.workspaces.find((w) => w.source === "orca");
  assert.equal(ws?.kind, "worktree");
  // git filled the branch Orca's metadata doesn't hold.
  assert.equal(ws?.branch, "intro");
});

test("git worktree list", async () => {
  const { p, fx } = await shared;
  // Each repo's own list: the App's Conductor worktree (App came from
  // local.db) is adopted here, before the detector; both detached ones are
  // skipped; main checkouts are their projects, not workspaces.
  assert.deepEqual(found(p, "disk"), { projects: 0, workspaces: 3, presets: 0, skipped: ["detached", "detached"] });
  const fx1 = p.records.workspaces.find((w) => w.source === "disk");
  assert.equal(fx1?.branch, "feature-x");
  assert.equal(fx1?.path, path.join(fx.home, "conductor", "workspaces", "app", "feature-x"));
});

test("detector roots", async () => {
  const { p, fx } = await shared;
  // A repo no other source knows, found through T3 Code's root.
  assert.deepEqual(found(p, "detector"), { projects: 1, workspaces: 1, presets: 0, skipped: [] });
  const proj = p.records.projects.find((r) => r.source === "detector");
  assert.deepEqual({ tool: proj?.tool, path: proj?.repo_path }, { tool: "t3code", path: fx.repos.solo });
  const ws = p.records.workspaces.find((w) => w.source === "detector");
  assert.deepEqual({ branch: ws?.branch, path: ws?.path }, { branch: "fix-login", path: path.join(fx.home, ".t3", "worktrees", "solo", "fix-login") });
});

test("repo configs", async () => {
  const { p } = await shared;
  const launchRow = p.rows.find((r) => r.kind === "project" && r.label === "Launch site");
  assert.deepEqual(launchRow?.commands?.map((c) => `${c.phase}:${c.command}:${c.file}`), ["setup:bun install:.paradev/config.json", "run:bun dev:.paradev/config.json"]);
  const docsRow = p.rows.find((r) => r.kind === "project" && r.label === "Docs");
  assert.deepEqual(docsRow?.commands?.map((c) => c.command), ["npm ci"]);
  // Shown, never run: no marker of any kind on disk, and the order of
  // sources is the spec's.
  assert.deepEqual(p.preview.sources.map((s) => s.source), ["paradev-v2", "paradev-v1", "orca", "disk", "detector"]);
  assert.equal(fs.existsSync(path.join(fxShared.repos.launch, "node_modules")), false);
});
