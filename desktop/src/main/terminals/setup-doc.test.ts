// T-52: SETUP.md has a Terminals (2.2) section naming the four variables,
// and the two stale lines are gone (SPEC CR50): no sentence says the 2.1
// runner was deleted in W01-SEC-15c, and none says the terminal strips
// escape codes until L-W13-1 (cleared 2026-11-25).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const setup = fs.readFileSync(path.resolve(__dirname, "../../../../docs/founderos/SETUP.md"), "utf8");
const sentences = setup.split(/(?<=[.!?])\s+|\n/);

test('SETUP.md has a "Terminals (2.2)" section naming FOS_PTY_DAEMON_SOCKET, FOS_WORKTREES_DIR, FOS_IMPORT_SOURCES and FOS_HARNESSES', () => {
  const start = setup.indexOf("\n## Terminals (2.2)\n");
  assert.ok(start >= 0, "no Terminals (2.2) section");
  const rest = setup.slice(start + 1);
  const end = rest.slice(3).search(/\n## /);
  const section = end >= 0 ? rest.slice(0, end + 3) : rest;
  for (const v of ["FOS_PTY_DAEMON_SOCKET", "FOS_WORKTREES_DIR", "FOS_IMPORT_SOURCES", "FOS_HARNESSES"]) assert.match(section, new RegExp(v), v);
  for (const topic of [/Quit completely/, /Import from other tools/, /import-dry-run/, /harness/i, /socket/]) assert.match(section, topic);
});

test("no sentence says the runner was deleted in W01-SEC-15c", () => {
  for (const s of sentences) assert.doesNotMatch(s, /deleted in W01-SEC-15c/, s);
});

test("no sentence says escape codes are stripped until L-W13-1", () => {
  for (const s of sentences) {
    if (/L-W13-1/.test(s)) assert.doesNotMatch(s, /strip/i, s);
    assert.doesNotMatch(s, /escape codes stripped/i, s);
  }
});
