// S-I-05 (S §4 I4): every SQL string the importer has is a fixed, single,
// read-only SELECT with explicit columns: never `*`, never env_json, never
// the custom agent definitions setting. The guard runs nothing else.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { FIXED_STATEMENTS, SQL } from "../terminals/importer/sql";
import { NEVER_READ, sqlProblem } from "./read-guard";

const IMPORTER = path.resolve(__dirname, "../terminals/importer");

test("every importer statement passes the guard's SQL check", () => {
  assert.ok(FIXED_STATEMENTS.length >= 6);
  for (const [name, sql] of Object.entries(SQL)) {
    assert.equal(sqlProblem(sql), null, name);
    assert.match(sql, /^SELECT [a-z_]+(, [a-z_]+)* FROM [a-z_]+$/, name);
    for (const c of [...Object.values(NEVER_READ.columns).flat(), ...NEVER_READ.settings]) assert.doesNotMatch(sql, new RegExp(c, "i"), name);
  }
});

test("no other SQL string lives in the importer's code", () => {
  const files = fs.readdirSync(IMPORTER).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "sql.ts");
  for (const f of files) {
    const text = fs.readFileSync(path.join(IMPORTER, f), "utf8");
    assert.doesNotMatch(text, /["'`]\s*(SELECT|PRAGMA|ATTACH|INSERT|UPDATE|DELETE)\s/i, f);
  }
});

test("the check refuses what the guard must never run", () => {
  for (const bad of [
    "SELECT * FROM projects",
    "SELECT id, env_json FROM host_agent_configs",
    "SELECT agent_custom_definitions FROM settings",
    "SELECT id FROM projects; DELETE FROM projects",
    "PRAGMA wal_checkpoint(TRUNCATE)",
    "ATTACH DATABASE 'x' AS y",
    `${SQL.hostProjects} `,
  ]) {
    assert.notEqual(sqlProblem(bad), null, bad);
  }
});
