// T-51 (SPEC run rule 2, T §3.14): every ported file keeps Paradev's MIT
// header with the commit and a line naming FounderOS's changes, and has a
// row in THIRD_PARTY_NOTICES.md; every row's files exist. Every npm package
// Terminals added has a row too.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(__dirname, "../../../..");
const notices = fs.readFileSync(path.join(root, "THIRD_PARTY_NOTICES.md"), "utf8");
const ported = notices.slice(notices.indexOf("## Ported source"), notices.indexOf("## npm packages"));

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

// Rows: the backticked desktop/ or web/ paths in each row's first cell.
const rows = ported
  .split("\n")
  .filter((l) => l.startsWith("| `"))
  .map((l) => [...l.split("|")[1].matchAll(/`((?:desktop|web)\/[^`]+)`/g)].map((m) => m[1]));
const named = rows.flat().filter((p) => !p.endsWith("/**"));
const globs = rows.flat().filter((p) => p.endsWith("/**")).map((p) => p.slice(0, -3));

const declaresPort = (text: string) => /ParadevAI\/Paradev/.test(text.split("\n").slice(0, 60).join("\n"));

function header(file: string): string {
  return fs.readFileSync(file, "utf8").split("\n").slice(0, 60).join("\n");
}

test("every ported file has the MIT header and a notices row", () => {
  assert.ok(named.length >= 5 && globs.length >= 2, "the table didn't parse");
  // Every row's files exist and carry the header.
  for (const rel of named) {
    const f = path.join(root, rel);
    assert.ok(fs.existsSync(f), `${rel} is in the notices but missing`);
    const h = header(f);
    for (const must of [/ParadevAI\/Paradev/, /0d1dedac/, /MIT/, /Superset Inc\./, /FounderOS change/]) assert.match(h, must, `${rel}: ${must}`);
  }
  // Every file that says it's ported is covered by a row, with the header.
  const declared = [...sources(path.join(root, "desktop/src")), ...sources(path.join(root, "web/src"))].filter((f) => declaresPort(fs.readFileSync(f, "utf8")));
  assert.ok(declared.length >= named.length);
  for (const f of declared) {
    const rel = path.relative(root, f).split(path.sep).join("/");
    assert.ok(named.includes(rel) || globs.some((g) => rel.startsWith(`${g}/`)), `${rel} is ported but has no THIRD_PARTY_NOTICES.md row`);
    const h = header(f);
    for (const must of [/0d1dedac/, /MIT/, /Superset Inc\./]) assert.match(h, must, `${rel}: ${must}`);
  }
  // The daemon's UPSTREAM lists what it ported; each of those has the full header.
  const upstream = fs.readFileSync(path.join(root, "desktop/src/main/pty-daemon/UPSTREAM"), "utf8");
  const list = (upstream.match(/^ported=(.*)$/m)?.[1] ?? "").split(/\s+/).filter(Boolean);
  assert.ok(list.length > 5);
  for (const rel of list) {
    const h = header(path.join(root, "desktop/src/main/pty-daemon", rel));
    for (const must of [/ParadevAI\/Paradev/, /0d1dedac/, /MIT/, /FounderOS change/]) assert.match(h, must, `pty-daemon/${rel}: ${must}`);
  }
});

test("every npm package Terminals added has a notices row", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "desktop/package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
  for (const name of ["@xterm/headless", "@xterm/addon-serialize", "smol-toml", "js-yaml"]) {
    const v = pkg.dependencies[name] ?? pkg.devDependencies[name];
    assert.ok(v, `${name} isn't a desktop dependency`);
    assert.match(notices, new RegExp("\\| `" + name.replace(/[/@]/g, "\\$&") + "` \\| " + v.replace(/[.^~]/g, "\\$&") + " \\|"), name);
  }
  assert.match(notices, /BSD 3-Clause License/);
});
