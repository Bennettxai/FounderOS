// T-43: the importer's SQL is a fixed list: explicit columns, never `*`,
// never env_json, nothing but SELECT, and no other SQL in the importer.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { FIXED_STATEMENTS, SQL } from "./sql";

test("statements are the fixed list, no star, no env_json", () => {
  assert.equal(FIXED_STATEMENTS.length, 6);
  for (const s of FIXED_STATEMENTS) {
    assert.match(s, /^SELECT [a-z_]+(, [a-z_]+)* FROM (projects|workspaces|worktrees|host_agent_configs)$/, s);
    assert.doesNotMatch(s, /\*/);
    assert.doesNotMatch(s, /env/i);
    assert.doesNotMatch(s, /settings|agent_custom_definitions|chat|messages|token/i);
  }
  assert.match(SQL.hostAgentConfigs, /args_json/);
  // No other file of the importer holds SQL or opens a database or a file.
  for (const f of fs.readdirSync(__dirname).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts") && n !== "sql.ts")) {
    const text = fs.readFileSync(path.join(__dirname, f), "utf8");
    assert.doesNotMatch(text, /\bSELECT\b|\bPRAGMA\b|\bINSERT\b|\bUPDATE\b/, f);
    assert.doesNotMatch(text, /from "(node:)?fs"|require\("(node:)?fs"\)|better-sqlite3|node:sqlite/, f);
  }
});
