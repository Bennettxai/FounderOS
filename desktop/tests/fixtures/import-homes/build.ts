// Fixture homes for the importer (T-42 to T-47), built at test time so no
// binary database is committed (as S's fixture homes are). One home holds
// every source: Paradev's CLI (a fake that prints JSON), host.db, local.db
// and app-state.json, Orca's profile index and data, repositories with
// worktrees (one detached), a detector root, and a unique canary string in
// every never-read file and field. The never-read files come from S's list
// through tests/fixtures/s22/build.ts (S-I-11: one source, no copy here); the
// never-read fields and columns (host.db's env column, local.db's custom
// agent setting, Orca's settings, SSH targets, automations and workspace
// session, Paradev's theme and hotkey state) carry canaries below.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { writeNeverReadFiles } from "../s22/build";

export interface FixtureHome {
  root: string; // holds home/ and outside/
  home: string;
  outside: string;
  canary: string; // one prefix shared by every canary
  canaries: string[]; // every canary value
  neverRead: string[]; // every never-read file (absolute)
  repos: { launch: string; app: string; docs: string; solo: string };
}

function git(cwd: string, home: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: { HOME: home, PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", GIT_CONFIG_NOSYSTEM: "1" },
    stdio: "ignore",
  });
}

function repo(dir: string, home: string, files: Record<string, string> = {}) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, home, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "README.md"), "fixture\n");
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  git(dir, home, "add", "README.md");
  git(dir, home, "commit", "-q", "-m", "first");
}

export function buildFixtureHome(opts: { cli?: "ok" | "fail" | "none" } = {}): FixtureHome {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-import-home-")));
  const home = path.join(root, "home");
  const outside = path.join(root, "outside");
  fs.mkdirSync(home);
  fs.mkdirSync(outside);
  const canary = `FOSCANARY${crypto.randomBytes(6).toString("hex")}`;
  const canaries: string[] = [];
  const neverRead: string[] = [];
  const c = (tag: string) => {
    const v = `${canary}_${tag}`;
    canaries.push(v);
    return v;
  };

  // Repositories.
  const pd = path.join(home, ".paradev");
  const launch = path.join(pd, "projects", "launch-site");
  repo(launch, home, { ".paradev/config.json": JSON.stringify({ setup: ["bun install"], run: ["bun dev"] }) });
  const hero = path.join(pd, "worktrees", "launch-site", "hero");
  git(launch, home, "worktree", "add", "-q", "-b", "hero", hero);
  const oldWt = path.join(pd, "worktrees", "launch-site", "old");
  git(launch, home, "worktree", "add", "-q", "-b", "old", oldWt);
  const detached = path.join(pd, "worktrees", "launch-site", "detached");
  git(launch, home, "worktree", "add", "-q", "--detach", detached);
  const oldProject = path.join(pd, "projects", "old-thing");
  repo(oldProject, home);
  const session = path.join(pd, "sessions", "scratch-1");
  repo(session, home);
  const outsideRepo = path.join(outside, "elsewhere");
  repo(outsideRepo, home);
  const app = path.join(home, "code", "app");
  repo(app, home);
  const conductorWt = path.join(home, "conductor", "workspaces", "app", "feature-x");
  fs.mkdirSync(path.dirname(conductorWt), { recursive: true });
  git(app, home, "worktree", "add", "-q", "-b", "feature-x", conductorWt);
  const conductorDetached = path.join(home, "conductor", "workspaces", "app", "loose");
  git(app, home, "worktree", "add", "-q", "--detach", conductorDetached);
  // A repo only the detector finds: its one worktree is under T3 Code's root.
  const solo = path.join(home, "code", "solo");
  repo(solo, home);
  const t3 = path.join(home, ".t3", "worktrees", "solo", "fix-login");
  fs.mkdirSync(path.dirname(t3), { recursive: true });
  git(solo, home, "worktree", "add", "-q", "-b", "fix-login", t3);
  const docs = path.join(home, "orca", "projects", "docs");
  repo(docs, home, { "orca.yaml": "scripts:\n  setup: |\n    npm ci\n" });
  const docsWt = path.join(home, "orca", "workspaces", "docs", "intro");
  fs.mkdirSync(path.dirname(docsWt), { recursive: true });
  git(docs, home, "worktree", "add", "-q", "-b", "intro", docsWt);

  // Paradev's CLI: a fake that prints JSON (and never reads anything).
  if ((opts.cli ?? "ok") !== "none") {
    const bin = path.join(pd, "bin", "paradev");
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    const projects = JSON.stringify([{ id: "proj_launch", name: "Launch site", repo: "acme/launch-site", path: launch }]);
    const workspaces = JSON.stringify([{ id: "ws_hero", name: "Hero", branch: "hero", projectId: "proj_launch", projectName: "Launch site", hostId: "h", tags: "", url: c("cliurl"), webUrl: "x" }]);
    const script =
      opts.cli === "fail"
        ? "#!/bin/sh\necho 'not signed in' >&2\nexit 3\n"
        : `#!/bin/sh\ncase "$1 $2" in\n  "projects list") printf '%s' '${projects}' ;;\n  "workspaces list") printf '%s' '${workspaces}' ;;\n  *) echo 'no desktop app' >&2; exit 4 ;;\nesac\n`;
    fs.writeFileSync(bin, script, { mode: 0o755 });
  }

  // Every never-read file, from S's list (S-I-11).
  neverRead.push(...writeNeverReadFiles(home, path.relative(home, launch), c));
  fs.mkdirSync(path.join(pd, "host", "org1"), { recursive: true });

  // host.db.
  const hostDb = new DatabaseSync(path.join(pd, "host", "org1", "host.db"));
  hostDb.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, repo_path TEXT NOT NULL, repo_url TEXT, color TEXT, worktree_base_dir TEXT, name TEXT NOT NULL DEFAULT '', deleted_at INTEGER, naming_instructions TEXT);
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, project_id TEXT, worktree_path TEXT NOT NULL, branch TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', type TEXT, archived_at INTEGER, task_id TEXT);
    CREATE TABLE host_agent_configs (id TEXT PRIMARY KEY, preset_id TEXT NOT NULL, label TEXT NOT NULL, command TEXT NOT NULL, args_json TEXT NOT NULL DEFAULT '[]', prompt_transport TEXT NOT NULL, prompt_args_json TEXT NOT NULL DEFAULT '[]', resume_args_json TEXT NOT NULL DEFAULT '[]', fork_args_json TEXT NOT NULL DEFAULT '[]', env_json TEXT NOT NULL DEFAULT '{}');
  `);
  const ins = (sql: string, ...v: (string | number | null)[]) => hostDb.prepare(sql).run(...v);
  ins("INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)", "proj_launch", launch, "https://github.com/acme/launch-site.git", "#ff5500", null, "Launch site", null, c("naming"));
  ins("INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)", "proj_old", oldProject, null, null, null, "Old thing", 1733900000000, null);
  ins("INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)", "proj_out", outsideRepo, null, null, null, "Elsewhere", null, null);
  ins("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)", "ws_hero", "proj_launch", hero, "hero", "Hero", "worktree", null, c("task"));
  ins("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)", "ws_main", "proj_launch", launch, "main", "Main", "local", null, null);
  ins("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)", "ws_old", "proj_launch", oldWt, "old", "Old", "worktree", 1733900000000, null);
  ins("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)", "ws_gone", "proj_launch", path.join(pd, "worktrees", "launch-site", "gone"), "gone", "Gone", "worktree", null, null);
  ins("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)", "ws_session", null, session, "main", "Scratch", "session", null, null);
  ins("INSERT INTO host_agent_configs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", "cfg1", "claude", "Claude Code", "claude", "[]", "argv", "[]", '["--resume"]', '["--fork-session"]', JSON.stringify({ ANTHROPIC_API_KEY: c("envjson") }));
  ins("INSERT INTO host_agent_configs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", "cfg2", "codex", "Codex", "codex", '["--fake-loosen"]', "argument", "[]", "[]", "[]", "{}");
  hostDb.close();

  // local.db (v1): one project, its main checkout, and the custom agent setting.
  const localDb = new DatabaseSync(path.join(pd, "local.db"));
  localDb.exec(`
    CREATE TABLE projects (id TEXT, main_repo_path TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, default_branch TEXT);
    CREATE TABLE worktrees (id TEXT, project_id TEXT, path TEXT NOT NULL, branch TEXT NOT NULL);
    CREATE TABLE workspaces (id TEXT, project_id TEXT, worktree_id TEXT, type TEXT NOT NULL, branch TEXT NOT NULL, name TEXT NOT NULL);
    CREATE TABLE settings (id INTEGER, agent_custom_definitions TEXT, terminal_presets TEXT);
  `);
  localDb.prepare("INSERT INTO projects VALUES (?, ?, ?, ?, ?)").run("v1p", app, "App", "blue", "main");
  localDb.prepare("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?)").run("v1w", "v1p", null, "branch", "main", "App main");
  localDb.prepare("INSERT INTO settings VALUES (1, ?, ?)").run(JSON.stringify([{ env: c("customdefs") }]), "[]");
  localDb.close();

  fs.writeFileSync(
    path.join(pd, "app-state.json"),
    JSON.stringify({ tabsState: { tabs: [], panes: {} }, themeState: { customThemes: [{ name: c("theme") }] }, hotkeysState: { version: 1 } }),
  );

  // Orca.
  const orca = path.join(home, "Library", "Application Support", "Orca");
  fs.mkdirSync(path.join(orca, "profiles", "prof1"), { recursive: true });
  fs.writeFileSync(
    path.join(orca, "orca-profile-index.json"),
    JSON.stringify({ schemaVersion: 1, activeProfileId: "prof1", profiles: [{ id: "prof1", name: `${c("profilename")}@example.com` }] }),
  );
  const orcaData = {
    repos: [{ id: "r1", path: docs, displayName: "Docs", badgeColor: "blue", upstream: c("upstream"), addedAt: 1 }],
    projects: [{ id: "op1", displayName: "Docs project", badgeColor: "x", sourceRepoIds: ["r1"] }],
    worktreeMeta: { [`r1::${docsWt}`]: { displayName: "Intro", comment: c("comment"), isArchived: false, isPinned: true, linkedPR: 4 } },
    workspaceSession: { tabsByWorktree: { k: [{ id: "t", title: c("session") }] } },
    automations: [{ name: "a", prompt: c("automation") }],
    sshTargets: [{ host: c("ssh"), user: "root" }],
    settings: {
      opencodeSessionCookie: c("cookie"),
      codexManagedAccounts: [{ email: `${c("acct")}@example.com`, managedHomePath: "/x", providerAccountId: c("acctid") }],
      httpProxyUrl: `http://${c("proxy")}.example.com:8080`,
      nested: { deep: [{ a: c("deep") }, "x\\\"y", 1.5e3, true, null] },
    },
  };
  fs.writeFileSync(path.join(orca, "profiles", "prof1", "orca-data.json"), JSON.stringify(orcaData));

  return { root, home, outside, canary, canaries, neverRead, repos: { launch, app, docs, solo } };
}
