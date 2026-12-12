// T-51: branding-check allows only the import source labels.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { findBranding, scan } from "./branding-check.mjs";

test("only the import source labels pass", () => {
  for (const ok of ['x("Paradev")', "label:'Orca'", 'h("Import from Paradev")', "`Import from Orca`", "superset()", "isSuperset", "orcas"]) {
    assert.deepEqual(findBranding(ok), [], ok);
  }
  // CR77: the Usage overview's data-source sentence is allowed, exactly.
  assert.deepEqual(findBranding('children:"Agent board, your Paradev sessions, plain terminals, and crons or headless runs."'), []);
  for (const bad of ['"Agent board, your Paradev sessions"', '"Superset"', '"Paradev Terminals"', "Orca workspace", '"Import from Superset"']) {
    assert.equal(findBranding(bad).length, 1, bad);
  }
});

test("scans a built folder, skipping source maps", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-brand-"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "assets", "a.js"), 'const s=[{label:"Paradev"},{label:"Orca"}];');
  fs.writeFileSync(path.join(dir, "assets", "a.js.map"), '{"sourcesContent":["// Copyright (c) 2025-2026 Superset Inc."]}');
  assert.deepEqual(scan(dir), []);
  fs.writeFileSync(path.join(dir, "index.html"), "<title>Paradev</title>");
  assert.equal(scan(dir).length, 1);
});
