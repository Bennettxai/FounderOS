// T-26: the config resolver's order, merge, ported TOML schema, Orca
// mapping, [mcp] ignored, and refusals (a symlink to .env, a file outside
// the repo) before any open.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fsConfigReader } from "./reader-fs";
import { ConfigRefused, resolveConfig } from "./resolve";
import { parseProjectConfig } from "./schema";

function repo(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-cfg-")));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const TOML = `
[setup]
run = ["bun install", "bun run db:migrate"]

[archive]
run = "rm -rf dist"

[terminals.dev]
run = "bun dev"
default = true

[terminals.docs]
run = "bun docs"

[ports.web]
default = 3000
label = "Web"
preview = true

[mcp]
enabled = true
allow = ["linear@superset"]
`;

test("precedence", () => {
  const all = repo({
    ".paradev/config.toml": TOML,
    ".paradev/config.json": JSON.stringify({ setup: ["json-setup"] }),
    ".superset/config.json": JSON.stringify({ setup: ["superset-setup"] }),
    "orca.yaml": "scripts:\n  setup: orca-setup\n",
    ".paradev/setup.sh": "echo script\n",
  });
  const r = resolveConfig(fsConfigReader(all));
  assert.equal(r.family, "paradev-toml");
  assert.deepEqual(r.sources, [".paradev/config.toml"]);
  assert.deepEqual(
    r.commands.map((c) => `${c.phase}:${c.command}`),
    ["setup:bun install", "setup:bun run db:migrate", "teardown:rm -rf dist", "run:bun dev"],
  );
  assert.ok(r.commands.every((c) => c.file === ".paradev/config.toml"));
  assert.deepEqual(r.ports, [{ name: "web", port: 3000, label: "Web", preview: true }]);
  // Take the TOML away and each next family wins in turn.
  fs.rmSync(path.join(all, ".paradev/config.toml"));
  assert.equal(resolveConfig(fsConfigReader(all)).family, "paradev-json");
  fs.rmSync(path.join(all, ".paradev/config.json"));
  assert.equal(resolveConfig(fsConfigReader(all)).family, "superset-json");
  fs.rmSync(path.join(all, ".superset"), { recursive: true });
  assert.equal(resolveConfig(fsConfigReader(all)).family, "orca");
  fs.rmSync(path.join(all, "orca.yaml"));
  const s = resolveConfig(fsConfigReader(all));
  assert.equal(s.family, "scripts");
  assert.deepEqual(s.commands, [{ phase: "setup", command: "sh ./.paradev/setup.sh", file: ".paradev/setup.sh" }]);
  fs.rmSync(path.join(all, ".paradev"), { recursive: true });
  assert.equal(resolveConfig(fsConfigReader(all)).family, "none");
});

test("json and local merge per key", () => {
  const dir = repo({
    ".paradev/config.json": JSON.stringify({ setup: ["bun install"], teardown: ["rm -rf dist"], run: ["bun dev"], ports: [3000] }),
    ".paradev/config.local.json": JSON.stringify({ setup: ["bun install", "direnv allow"] }),
    ".paradev/ports.json": JSON.stringify({ ports: [{ port: 3000, label: "Site" }, { port: 6006, label: "Storybook" }] }),
  });
  const r = resolveConfig(fsConfigReader(dir));
  assert.equal(r.family, "paradev-json");
  assert.deepEqual(r.sources, [".paradev/config.json", ".paradev/config.local.json", ".paradev/ports.json"]);
  assert.deepEqual(
    r.commands.map((c) => `${c.phase}:${c.command}`),
    ["setup:bun install", "setup:direnv allow", "teardown:rm -rf dist", "run:bun dev"],
  );
  assert.deepEqual(r.ports, [
    { name: "p3000", port: 3000, label: "Site", preview: true },
    { name: "p6006", port: 6006, label: "Storybook", preview: false },
  ]);
  // The TOML family's local overlay replaces whole arrays, as Paradev's does.
  const t = repo({ ".paradev/config.toml": TOML, ".paradev/config.local.toml": '[setup]\nrun = ["make"]\n' });
  assert.deepEqual(resolveConfig(fsConfigReader(t)).commands.filter((c) => c.phase === "setup").map((c) => c.command), ["make"]);
});

test("orca mapping", () => {
  const dir = repo({
    "orca.yaml": [
      "scripts:",
      "  setup: |",
      "    bun install",
      "    cp \"$ORCA_ROOT_PATH/.env\" .env",
      "  archive: |",
      "    rm -rf dist",
      "defaultTabs:",
      "  - title: Agent",
      "  - title: Dev",
      "    command: bun dev",
      "  - title: Storybook",
      "    command: bun storybook",
      "worktree:",
      "  sharedDirectories:",
      "    - .cache",
      "issueCommand: gh issue view",
    ].join("\n"),
  });
  const r = resolveConfig(fsConfigReader(dir));
  assert.equal(r.family, "orca");
  assert.equal(r.orcaEnv, true);
  assert.deepEqual(
    r.commands.map((c) => `${c.phase}:${c.command}`),
    ['setup:bun install\ncp "$ORCA_ROOT_PATH/.env" .env', "teardown:rm -rf dist", "run:bun dev"],
  );
  assert.deepEqual(r.terminals.map((t) => [t.name, t.default, t.commands[0]]), [["dev", true, "bun dev"], ["storybook", false, "bun storybook"]]);
  // A YAML tag that would build an object is refused, not run.
  const bad = repo({ "orca.yaml": "scripts: !!js/function 'function(){}'\n" });
  assert.deepEqual(resolveConfig(fsConfigReader(bad)).problems, [{ file: "orca.yaml", reason: "parse_error" }]);
});

test("mcp ignored", () => {
  const r = parseProjectConfig(TOML);
  assert.ok(r.ok);
  assert.equal("mcp" in r.config, false);
  const resolved = resolveConfig(fsConfigReader(repo({ ".paradev/config.toml": TOML })));
  assert.doesNotMatch(JSON.stringify(resolved), /linear@superset|mcp/);
  // The schema stays strict elsewhere: an unknown table, a bad name, 14 previews.
  assert.deepEqual(parseProjectConfig("[setup]\nrun = 1\n"), { ok: false, error: "invalid" });
  assert.deepEqual(parseProjectConfig("[terminals.Dev]\nrun = 'x'\n"), { ok: false, error: "invalid" });
  assert.deepEqual(parseProjectConfig("[nope]\n"), { ok: false, error: "invalid" });
  const previews = Array.from({ length: 14 }, (_, i) => `[ports.p${i}]\ndefault = ${3000 + i}\npreview = true\n`).join("");
  assert.deepEqual(parseProjectConfig(previews), { ok: false, error: "invalid" });
  assert.deepEqual(parseProjectConfig("[setup\n"), { ok: false, error: "parse_error" });
});

test("symlink to .env refused", () => {
  const canary = "FOS_CANARY_CFG_7d1f";
  const outside = repo({ "secret.txt": canary });
  const dir = repo({ ".env": `KEY=${canary}\n`, ".env.local": `KEY=${canary}\n` });
  fs.mkdirSync(path.join(dir, ".paradev"));
  fs.symlinkSync(path.join(dir, ".env"), path.join(dir, ".paradev", "config.json"));
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "orca.yaml"));
  fs.symlinkSync("../.env.local", path.join(dir, ".paradev", "config.toml"));
  const opened: string[] = [];
  const realOpen = fs.openSync;
  (fs as { openSync: typeof fs.openSync }).openSync = ((p: fs.PathLike, ...rest: unknown[]) => {
    opened.push(String(p));
    return (realOpen as (...a: unknown[]) => number)(p, ...rest);
  }) as typeof fs.openSync;
  try {
    const r = resolveConfig(fsConfigReader(dir));
    assert.equal(r.family, "none");
    assert.deepEqual(
      r.problems.map((p) => `${p.file}:${p.reason}`).sort(),
      [".paradev/config.json:not_config", ".paradev/config.toml:not_config", "orca.yaml:outside_repo"],
    );
    assert.doesNotMatch(JSON.stringify(r), new RegExp(canary));
  } finally {
    (fs as { openSync: typeof fs.openSync }).openSync = realOpen;
  }
  assert.deepEqual(opened.filter((p) => /\.env|secret/.test(p)), []);
  // The never-read hook refuses too; and nothing outside the list is asked for.
  const ok = repo({ ".paradev/config.toml": TOML });
  const r2 = resolveConfig(fsConfigReader(ok, { isNeverRead: () => true }));
  assert.deepEqual(r2.problems.map((p) => p.reason), ["never_read"]);
  assert.throws(() => fsConfigReader(ok).read(".env"), ConfigRefused);
});
