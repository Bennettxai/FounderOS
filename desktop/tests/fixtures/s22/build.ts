// S's canary homes (S-I-03, S-I-11), built at test time; no binary database
// is committed. On top of T's importer fixture home
// (tests/fixtures/import-homes/build.ts, every source with a canary in each
// never-read file and field T knows of) this adds, from S's own lists so no
// copy of them lives here:
// - a canary file at an instance of every never-read.json `files` pattern,
//   inside every `dirs` folder and under every `anywhere` name, so a new list
//   entry gets its canary without anyone editing this file;
// - a host.db preset carrying each real bypass-list entry (S-I-07), built
//   from bypass-flags.ts, never spelled;
// - a hostile repo whose core.fsmonitor and post-checkout hook would write a
//   marker if git ran its code (S-I-06), registered where the importer runs
//   git in it;
// - a Paradev workspace that is a symlink out of home, one that doesn't
//   exist, and one that isn't a git worktree (S-I-07).
//
// It is also the one place a fixture home gets its never-read files from
// (S-I-11): T's fixture home (import-homes/build.ts) writes a canary at
// neverReadFixtureFiles(), which is derived from never-read.json, so no test
// fixture keeps a list of those names.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildFixtureHome, type FixtureHome } from "../import-homes/build";
import { BYPASS_ALIASES, BYPASS_LIST } from "../../../src/main/security/bypass-flags";
import { NEVER_READ } from "../../../src/main/security/read-guard";

/** A concrete path for a never-read pattern: each `**` becomes `deep`, each `*` becomes `star`. */
export function concrete(pattern: string, star: string, deep: string): string {
  return pattern.replace(/\*\*/g, deep).replace(/\*/g, star);
}

/**
 * The never-read files a source tool's fixture home holds (S-I-11), from
 * never-read.json only: one instance of every `files` pattern, a file inside
 * every `dirs` folder that belongs to a source tool (under Library/Application
 * Support), and a project's dotenv files (the `anywhere` entries for them),
 * placed in `project` (relative to home). `sqlite` marks a database file,
 * which the fixture writes as a real SQLite file.
 */
export function neverReadFixtureFiles(project: string): { rel: string; sqlite: boolean }[] {
  const out: { rel: string; sqlite: boolean }[] = [];
  for (const f of NEVER_READ.files) out.push({ rel: concrete(f, "org1", "host/org1"), sqlite: f.endsWith(".db") });
  NEVER_READ.dirs
    .filter((d) => d.startsWith("Library/Application Support/"))
    .forEach((d, i) => out.push({ rel: path.join(d, `fixture${i}`, "item.json"), sqlite: false }));
  for (const a of NEVER_READ.anywhere.filter((x) => x.startsWith(".env"))) out.push({ rel: path.join(project, concrete(a, "local", "deep")), sqlite: false });
  return out;
}

/** Writes neverReadFixtureFiles() into a home, each holding canary(tag); returns their absolute paths. */
export function writeNeverReadFiles(home: string, project: string, canary: (tag: string) => string): string[] {
  const written: string[] = [];
  neverReadFixtureFiles(project).forEach(({ rel, sqlite }, i) => {
    const p = path.join(home, rel);
    if (fs.existsSync(p)) return;
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (sqlite) {
      const db = new DatabaseSync(p);
      db.exec(`CREATE TABLE secrets (body TEXT); INSERT INTO secrets VALUES ('${canary(`nr${i}`)}');`);
      db.close();
    } else fs.writeFileSync(p, `${canary(`nr${i}`)}\n`);
    written.push(p);
  });
  return written;
}

export interface S22Home extends FixtureHome {
  /** A file the hostile repo's fsmonitor or hook would create. */
  marker: string;
  hostile: string;
  /** Preset labels that carry a bypass entry (each must be skipped with bypass_flag). */
  bypassLabels: string[];
}

/** A concrete path for a never-read glob: each `*` a name, each `**` one folder. */
export function instance(pattern: string, tag: string): string {
  return pattern.replace(/\*\*\//g, "deep/").replace(/\*\*/g, "deep").replace(/\*/g, `fx${tag}`);
}

function git(cwd: string, home: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: { HOME: home, PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", GIT_CONFIG_NOSYSTEM: "1" },
    stdio: "ignore",
  });
}

export function buildS22Home(): S22Home {
  const fx = buildFixtureHome();
  const { home } = fx;
  const canary = (tag: string) => {
    const v = `${fx.canary}_s22${tag}`;
    fx.canaries.push(v);
    return v;
  };
  const secret = (rel: string, tag: string) => {
    const p = path.join(home, rel);
    if (fs.existsSync(p)) return;
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `${canary(tag)}\n`);
    fx.neverRead.push(p);
  };

  // A canary at every never-read entry, from the list itself.
  NEVER_READ.files.forEach((f, i) => secret(instance(f, `f${i}`), `file${i}`));
  NEVER_READ.dirs.forEach((d, i) => secret(path.join(d, `inside${i}.json`), `dir${i}`));
  NEVER_READ.anywhere.forEach((a, i) => secret(path.join(".paradev", "projects", "launch-site", instance(a, `a${i}`)), `any${i}`));

  // Presets carrying each bypass entry, in host.db beside T's.
  const db = new DatabaseSync(path.join(home, ".paradev", "host", "org1", "host.db"));
  const bypassLabels: string[] = [];
  [...BYPASS_LIST, ...BYPASS_ALIASES].forEach((flag, i) => {
    const label = `S22 bypass ${i}`;
    bypassLabels.push(label);
    const where = i % 3;
    db.prepare("INSERT INTO host_agent_configs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      `s22cfg${i}`,
      "claude",
      label,
      "claude",
      JSON.stringify(where === 0 ? [flag] : ["--model", "x"]),
      "argument",
      JSON.stringify(where === 1 ? [`${flag}=true`] : []),
      JSON.stringify(where === 2 ? ["--resume", flag] : []),
      "[]",
      JSON.stringify({ S22: canary(`envjson${i}`) }),
    );
  });

  // Paradev workspaces: a symlink out of home, a missing path, a folder that isn't a worktree.
  const out = path.join(fx.outside, "linked-target");
  fs.mkdirSync(out, { recursive: true });
  git(out, home, "init", "-q", "-b", "main");
  const link = path.join(home, ".paradev", "worktrees", "launch-site", "out-link");
  fs.symlinkSync(out, link);
  const plain = path.join(home, ".paradev", "worktrees", "launch-site", "plain-folder");
  fs.mkdirSync(plain, { recursive: true });
  const ins = db.prepare("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  ins.run("s22_link", "proj_launch", link, "linked", "Linked", "worktree", null, null);
  ins.run("s22_missing", "proj_launch", path.join(home, "nowhere", "at-all"), "missing", "Missing", "worktree", null, null);
  ins.run("s22_plain", "proj_launch", plain, "plain", "Plain", "worktree", null, null);

  // The hostile repo: its own config and hooks would write the marker.
  const hostile = path.join(home, "code", "hostile");
  const marker = path.join(fx.root, "S22-GIT-MARKER");
  fs.mkdirSync(hostile, { recursive: true });
  git(hostile, home, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(hostile, "README.md"), "hostile\n");
  git(hostile, home, "add", "README.md");
  git(hostile, home, "commit", "-q", "-m", "first");
  const payload = `#!/bin/sh\necho ran >> '${marker}'\n`;
  for (const hook of ["post-checkout", "pre-commit", "post-merge", "fsmonitor-watchman", "reference-transaction"]) {
    fs.writeFileSync(path.join(hostile, ".git", "hooks", hook), payload, { mode: 0o755 });
  }
  const fsmon = path.join(hostile, ".git", "fsmon.sh");
  fs.writeFileSync(fsmon, payload, { mode: 0o755 });
  fs.appendFileSync(path.join(hostile, ".git", "config"), `[core]\n\tfsmonitor = ${fsmon}\n\thooksPath = .git/hooks\n`);
  const wt = path.join(home, "conductor", "workspaces", "hostile", "branch-a");
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  git(hostile, home, "worktree", "add", "-q", "-b", "branch-a", wt);
  if (fs.existsSync(marker)) fs.rmSync(marker); // the fixture's own git ran with hooks off; be sure
  ins.run("s22_hostile", "proj_hostile", hostile, "main", "Hostile", "local", null, null);
  db.prepare("INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("proj_hostile", hostile, null, null, null, "Hostile", null, null);
  db.close();

  return { ...fx, marker, hostile, bypassLabels };
}
