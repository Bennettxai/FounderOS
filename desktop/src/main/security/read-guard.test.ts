// S-I-01, S-I-02, S-I-11 (S §4 I1, I2): the importer's one door. Fixture
// homes in a temp folder; the owner's real home is never used.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { GuardRefused, type GuardSource } from "../terminals/importer/guard";
import { SQL } from "../terminals/importer/sql";
import { instance } from "../../../tests/fixtures/s22/build";
import neverJson from "./never-read.json";
import { allowedFor, createReadGuard, GUARD_SOURCES, IMPORT_ALLOW, NEVER_READ, neverReadReason, type ImportAllow } from "./read-guard";

function home() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-s22-guard-")));
  const h = path.join(root, "home");
  const put = (rel: string, text = "{}") => {
    const p = path.join(h, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
  };
  fs.mkdirSync(h, { recursive: true });
  return { root, h, put };
}

/** Counts fs opens while fn runs. */
function opensDuring<T>(fn: () => T): { result: T | Error; opens: string[] } {
  const opens: string[] = [];
  const o = fs.openSync;
  (fs as { openSync: unknown }).openSync = (p: fs.PathLike, ...rest: unknown[]) => {
    opens.push(String(p));
    return (o as (...a: unknown[]) => number)(p, ...rest);
  };
  try {
    return { result: fn(), opens };
  } catch (e) {
    return { result: e as Error, opens };
  } finally {
    (fs as { openSync: unknown }).openSync = o;
  }
}

const reason = (r: unknown) => (r instanceof GuardRefused ? r.reason : r instanceof Error ? `error: ${r.message}` : "read");

test("an allowlisted file is read once, read-only; the audit names it", () => {
  const { h, put } = home();
  const p = put(".paradev/app-state.json", '{"tabsState":{}}');
  const g = createReadGuard({ home: h });
  const { result, opens } = opensDuring(() => g.read("paradev", p, 1 << 20));
  assert.equal(Buffer.from(result as Uint8Array).toString(), '{"tabsState":{}}');
  assert.deepEqual(opens, [fs.realpathSync(p)]);
  assert.deepEqual(g.audit().opens, [{ path: fs.realpathSync(p), how: "read", flags: "r", source: "paradev" }]);
  assert.equal(g.opens, g.audit().opens);
});

test("anything off the source's list is refused before any open", () => {
  const { root, h, put } = home();
  const g = createReadGuard({ home: h });
  const cases: [GuardSource, string, string][] = [
    ["paradev", put(".paradev/other.json"), "not_allowed"],
    ["orca", put(".paradev/app-state.json"), "not_allowed"], // right file, wrong source
    ["detector", put("conductor/workspaces/a/file.json"), "not_allowed"],
    ["disk", put("code/app/README.md"), "not_allowed"],
    ["repo", put("code/app/package.json"), "not_allowed"],
    ["paradev", path.join(root, "outside.json"), "not_allowed"],
    ["paradev", path.join(h, ".paradev", "missing.json"), "unreadable"],
    ["paradev", "relative/app-state.json", "unreadable"],
  ];
  fs.writeFileSync(path.join(root, "outside.json"), "{}");
  for (const [src, p, want] of cases) {
    const { result, opens } = opensDuring(() => g.read(src, p, 1 << 20));
    assert.equal(reason(result), want, p);
    assert.deepEqual(opens, [], p);
  }
  // A file outside home is refused even when its name is allowlisted.
  const out = path.join(root, ".paradev", "app-state.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, "{}");
  const allowAll: ImportAllow = { ...IMPORT_ALLOW, paradev: { read: ["**/app-state.json", "../**"], sqlite: [] } };
  assert.equal(reason(opensDuring(() => createReadGuard({ home: h, allow: allowAll }).read("paradev", out, 1024)).result), "not_allowed");
});

test("a link with an allowed name that resolves to a never-read file is refused; so is a link named like one", () => {
  const { h, put } = home();
  const token = put(".paradev/terminal-host.token", "S22SECRET");
  const link = path.join(h, ".paradev", "app-state.json");
  fs.symlinkSync(token, link);
  const g = createReadGuard({ home: h });
  const r = opensDuring(() => g.read("paradev", link, 1024));
  assert.equal(reason(r.result), "never_read");
  assert.deepEqual(r.opens, []);
  const ok = put(".paradev/real-state.json");
  const envLink = path.join(h, "code", "app", ".env");
  fs.mkdirSync(path.dirname(envLink), { recursive: true });
  fs.symlinkSync(ok, envLink);
  assert.equal(reason(opensDuring(() => g.read("repo", envLink, 1024)).result), "never_read");
});

test("too large is refused before open; a zero cap reads nothing", () => {
  const { h, put } = home();
  const p = put(".paradev/app-state.json", "x".repeat(2048));
  const g = createReadGuard({ home: h });
  for (const cap of [1024, 0, -1, Number.NaN]) {
    const r = opensDuring(() => g.read("paradev", p, cap));
    assert.equal(reason(r.result), "too_large");
    assert.deepEqual(r.opens, []);
  }
});

test("sqlite: only allowlisted databases, only the importer's fixed statements, read-only", () => {
  const { h } = home();
  const dbp = path.join(h, ".paradev", "local.db");
  fs.mkdirSync(path.dirname(dbp), { recursive: true });
  const db = new DatabaseSync(dbp);
  db.exec("CREATE TABLE projects (id TEXT, main_repo_path TEXT, name TEXT, color TEXT, default_branch TEXT); INSERT INTO projects VALUES ('p','/x','X','blue','main')");
  db.close();
  const g = createReadGuard({ home: h });
  assert.deepEqual(JSON.parse(JSON.stringify(g.sqlite("paradev", dbp, SQL.localProjects))), [{ id: "p", main_repo_path: "/x", name: "X", color: "blue", default_branch: "main" }]);
  assert.equal(g.audit().opens[0].flags, "ro");
  for (const bad of ["SELECT * FROM projects", "DELETE FROM projects", `${SQL.localProjects}; DROP TABLE projects`]) {
    assert.equal(reason(opensDuring(() => g.sqlite("paradev", dbp, bad)).result), "not_allowed", bad);
  }
  assert.equal(reason(opensDuring(() => g.sqlite("orca", dbp, SQL.localProjects)).result), "not_allowed");
  const other = path.join(h, ".paradev", "other.db");
  fs.copyFileSync(dbp, other);
  assert.equal(reason(opensDuring(() => g.sqlite("paradev", other, SQL.localProjects)).result), "not_allowed");
});

test("listing and stat open no file; a never-read folder isn't listed", () => {
  const { h, put } = home();
  put("Library/Application Support/Orca/codex-accounts/a.json");
  put("conductor/workspaces/app/x/.git", "gitdir: /x");
  const g = createReadGuard({ home: h });
  const r = opensDuring(() => [
    g.list("detector", path.join(h, "conductor/workspaces/app")),
    g.kind("detector", path.join(h, "conductor")),
    g.realpath("detector", path.join(h, "conductor")),
  ]);
  assert.deepEqual(r.opens, []);
  assert.deepEqual((r.result as unknown[])[0], [{ name: "x", kind: "dir" }]);
  assert.equal(g.list("orca", path.join(h, "Library/Application Support/Orca/codex-accounts")), null);
  assert.equal(g.list("detector", "/etc"), null);
});

test("never-read wins: each entry is refused even when added to the allowlist", () => {
  const { h, put } = home();
  const entries = [
    ...NEVER_READ.files.map((f, i) => instance(f, `f${i}`)),
    ...NEVER_READ.dirs.map((d, i) => `${d}/inside${i}.json`),
    ...NEVER_READ.anywhere.map((a, i) => `code/app/${instance(a, `a${i}`)}`),
  ];
  for (const rel of entries) {
    const p = put(rel, "S22SECRET");
    const allow: ImportAllow = Object.fromEntries(GUARD_SOURCES.map((s) => [s, { read: [rel, "**"], sqlite: [rel, "**"] }])) as ImportAllow;
    const g = createReadGuard({ home: h, allow });
    for (const s of GUARD_SOURCES) {
      const r = opensDuring(() => g.read(s, p, 1 << 20));
      assert.equal(reason(r.result), "never_read", `${rel} via ${s}`);
      assert.deepEqual(r.opens, [], rel);
      assert.equal(reason(opensDuring(() => g.sqlite(s, p, SQL.localProjects)).result), "never_read", rel);
    }
    assert.ok(neverReadReason(rel), rel);
  }
});

test("never-read wins: the two lists share no path", () => {
  for (const [s, kinds] of Object.entries(IMPORT_ALLOW)) {
    for (const [kind, pats] of Object.entries(kinds)) {
      for (const p of pats) {
        for (const tag of ["x", "app"]) {
          const ex = instance(p, tag);
          assert.equal(neverReadReason(ex), null, `${s}.${kind} ${p} (as ${ex}) is on the never-read list`);
        }
        assert.ok(!NEVER_READ.files.includes(p) && !NEVER_READ.dirs.includes(p), p);
      }
    }
  }
  for (const f of NEVER_READ.files) {
    for (const s of GUARD_SOURCES) for (const k of ["read", "sqlite"] as const) assert.equal(allowedFor(instance(f, "x"), s, k), false, `${f} is allowed for ${s}.${k}`);
  }
});

test("single source: the guard's list is never-read.json, and the importer keeps no copy", () => {
  assert.equal(NEVER_READ, neverJson);
  const desktop = path.resolve(__dirname, "../../..");
  const root = path.resolve(desktop, "..");
  // Names that only a copy of the list would carry together.
  const names = [...new Set(NEVER_READ.files.map((f) => path.basename(f)).filter((n) => !n.includes("*") && n !== "Cookies"))];
  assert.ok(names.length >= 8);
  const files = execFileSync("git", ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "desktop/src", "desktop/tests", "scripts", "web/src"], { encoding: "utf8" })
    .split("\0")
    .filter((f) => /\.(ts|tsx|mjs|cjs|js|json)$/.test(f));
  const copies: string[] = [];
  for (const f of files) {
    if (f === "desktop/src/main/security/never-read.json") continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(root, f), "utf8");
    } catch {
      continue;
    }
    if (names.filter((n) => text.includes(n)).length >= 3) copies.push(f);
  }
  // S-I-11: T's fixture home and canary test take the list from
  // tests/fixtures/s22/build.ts and this module, so no file but
  // never-read.json names three or more entries.
  assert.deepEqual(copies, []);
  // And T's fixture home does take its never-read files from S's builder.
  const fixture = fs.readFileSync(path.join(desktop, "tests/fixtures/import-homes/build.ts"), "utf8");
  assert.match(fixture, /from "\.\.\/s22\/build"/);
  assert.match(fixture, /writeNeverReadFiles\(/);
  // The importer's own code names none of them (comments aside): it reads only through the guard.
  const code = files.filter((f) => /^desktop\/src\/main\/terminals\/(importer|config)\//.test(f) && !/\.test\.ts$|testing\.ts$/.test(f));
  assert.ok(code.length > 3);
  for (const f of code) {
    const text = fs
      .readFileSync(path.join(root, f), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const n of names) assert.ok(!text.includes(n), `${f} names ${n}`);
  }
});
