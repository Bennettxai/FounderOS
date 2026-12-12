// T-47 and S-I-12: the import's dry run on this Mac. It builds the same
// preview "Import from other tools" shows, read-only, and prints the counts
// per source and per skip reason, then every path it opened, each checked
// against the allowlist. Nothing is committed to Go and no script runs.
// With --audit it also checks, by stat only (nothing is opened), that every
// file in Paradev's and Orca's folders kept its size and mtime.
//
// Reads go through S's read guard (desktop/src/main/security/read-guard.ts,
// S-I-01), and presets go through S's one bypass list (bypass-flags.ts,
// S-H-04), so the counts match what the app would show. Every open the guard
// made is checked against S's import-allow.json for its source and kind, and
// against never-read.json. The Paradev CLI is not run unless --with-cli is
// given: it is a third-party binary that signs in and may use the network.
//
// --audit stats (lstat only, nothing opened) every file under the tools'
// folders before and after. A never-read folder is never listed: only the
// folder's own stat is compared. Files a running source tool writes itself
// while the dry run reads are left out of the comparison (SELF_WRITTEN, each
// with its reason); they are still stat'ed and reported.
//
// Run from the repo root: scripts/fos/terminals/import-dry-run [--audit] [--with-cli] [--json]
// Output names this Mac's paths: keep it in .run/, never commit it.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGit } from "../../../desktop/src/main/terminals/git";
import { execMinimal } from "../../../desktop/src/main/terminals/importer/exec";
import { buildPreview, telemetryCounts } from "../../../desktop/src/main/terminals/importer/preview";
import { importSources } from "../../../desktop/src/main/terminals/importer/ipc";
import { isBypassFlag } from "../../../desktop/src/main/security/bypass-flags";
import { allowedFor, createReadGuard, globRegExp, neverReadReason } from "../../../desktop/src/main/security/read-guard";

const args = new Set(process.argv.slice(2));
const home = fs.realpathSync(os.homedir());

/**
 * Files a running source tool writes on its own while the dry run reads
 * (relative to home, read-guard globs). Narrow on purpose: each names one
 * file of one tool, never a folder, so a change anywhere else still fails.
 */
export const SELF_WRITTEN: { pattern: string; why: string }[] = [
  { pattern: ".paradev/host/*/host-service.log", why: "Paradev's host service appends its log while it runs (seen changing during runs on Brody's Mac)" },
  { pattern: ".paradev/daemon.log", why: "Paradev's daemon appends its log while it runs" },
  { pattern: ".paradev/resources.jsonl", why: "Paradev appends its resource samples while it runs (seen changing); never-read, so only stat'ed" },
  { pattern: ".paradev/host/*/host.db-wal", why: "Paradev's host service writes host.db through its write-ahead log (seen changing); the guard's connection is mode=ro and query_only and writes no frame" },
  { pattern: ".paradev/local.db-wal", why: "Paradev's app writes local.db through its write-ahead log; the guard's connection is mode=ro and query_only" },
];
const selfWritten = (rel: string) => SELF_WRITTEN.some((s) => globRegExp(s.pattern).test(rel));
const relOf = (p: string) => path.relative(home, p).split(path.sep).join("/");

// Every file under the tools' folders, by lstat only: path -> size:mtime.
// A never-read folder is not listed; its own stat stands for it.
function snapshot(): Map<string, string> {
  const out = new Map<string, string>();
  const roots = [path.join(home, ".paradev"), path.join(home, "Library", "Application Support", "Orca"), path.join(home, "orca")];
  const stat = (p: string) => {
    try {
      const st = fs.lstatSync(p);
      out.set(p, `${st.size}:${st.mtimeMs}`);
    } catch {
      /* gone */
    }
  };
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        const nr = neverReadReason(relOf(p));
        if (nr?.startsWith("folder ")) stat(p);
        else if (depth < 3 && !["projects", "worktrees", "sessions", "node_modules", ".git", "workspaces"].includes(e.name)) walk(p, depth + 1);
      } else if (e.isFile()) stat(p);
    }
  };
  for (const r of roots) walk(r, 0);
  return out;
}

async function main() {
  const before = args.has("--audit") ? snapshot() : null;
  const guard = createReadGuard({ home });
  const which = "S's read-guard.ts";
  const started = Date.now();
  const p = await buildPreview({
    guard,
    git: runGit,
    home,
    machineId: "00000000-0000-7000-8000-000000000000",
    // S's one bypass list (S-H-04): a bypass preset is skipped, as in the app.
    isBypassFlag,
    exec: execMinimal(home),
    sources: importSources(process.env.FOS_IMPORT_SOURCES),
    withCli: args.has("--with-cli"),
  });
  const audit = guard.audit();
  const opens = audit.opens;
  const counts = telemetryCounts(p.preview);
  const total = { projects: 0, workspaces: 0, presets: 0 };
  for (const src of p.preview.sources) {
    total.projects += src.found.projects;
    total.workspaces += src.found.workspaces;
    total.presets += src.found.presets;
  }
  // Each open: on S's allowlist for the source and kind it was opened as, and not never-read.
  const notAllowed = opens.filter((o) => !allowedFor(relOf(o.path), o.source, o.how) || neverReadReason(relOf(o.path)) !== null);
  let changed: string[] = [];
  let toolWrote: string[] = [];
  let neverReadStatted = 0;
  if (before) {
    const after = snapshot();
    const diff = [...before].filter(([k, v]) => after.get(k) !== v).map(([k]) => k);
    toolWrote = diff.filter((k) => selfWritten(relOf(k)));
    changed = diff.filter((k) => !selfWritten(relOf(k)));
    neverReadStatted = [...before.keys()].filter((k) => neverReadReason(relOf(k)) !== null).length;
  }
  const report = {
    guard: which,
    cli: args.has("--with-cli") ? "run" : "not run (pass --with-cli)",
    ms: Date.now() - started,
    total,
    perSource: counts,
    rows: { projects: p.records.projects.length, workspaces: p.records.workspaces.length, presets: p.records.presets.length, unchecked: p.rows.filter((r) => !r.checked).length },
    opened: opens.map((o) => o.path),
    refused: audit.refused.length,
    listed: audit.listed.length,
    openedOutsideAllowlist: notAllowed.map((o) => o.path),
    audit: before ? { files: before.size, neverReadStatted, changed, toolWrote, selfWritten: SELF_WRITTEN } : null,
  };
  if (args.has("--json")) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    console.log(`Guard: ${report.guard}`);
    console.log(`Paradev CLI: ${report.cli}`);
    console.log(`Found: ${total.projects} projects, ${total.workspaces} workspaces, ${total.presets} presets`);
    for (const [src, c] of Object.entries(counts)) console.log(`  ${src}: ${JSON.stringify(c)}`);
    console.log(`Rows: ${JSON.stringify(report.rows)}`);
    console.log(`Opened (${opens.length}), each on the allowlist: ${notAllowed.length === 0 ? "yes" : "NO"}`);
    for (const o of opens) console.log(`  ${o.path}`);
    console.log(`Guard refused ${audit.refused.length} asks, listed ${audit.listed.length} folders`);
    if (before) {
      console.log(`Audit: ${before.size} files stat'ed before and after (${neverReadStatted} never-read, stat only), ${changed.length} changed`);
      for (const c of changed) console.log(`  changed: ${c}`);
      for (const c of toolWrote) console.log(`  written by the source tool itself (left out): ${c}`);
    }
  }
  const ok = notAllowed.length === 0 && changed.length === 0;
  process.exit(ok ? 0 : 1);
}

void main();
