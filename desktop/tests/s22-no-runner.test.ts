// S-H-18 (SPEC CR50, Q-S-8): the unwired 2.1 print-mode runner is gone, and
// no file under desktop/src starts a harness outside T's launcher. D46 gives
// harnesses one path: T's launcher builds S's H4 argv (CR67) and the PTY
// daemon runs it. A file that can start a process (child_process, node-pty,
// utilityProcess) and names a harness command as a whole string literal is a
// second path, and fails here.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import seed from "../src/main/terminals/presets.seed.json";

const DESKTOP = path.resolve(__dirname, "..");
const SRC = path.join(DESKTOP, "src");

/** T's launcher and the daemon that runs its argv. Paths relative to desktop/src. */
export const LAUNCHER = ["main/terminals/harness/", "main/pty-daemon/"];

/** Every harness command FounderOS seeds (T-30), plus the 2.1 runner's two. */
export const HARNESS_COMMANDS = [...new Set([...seed.presets.map((p) => p.command), "claude", "codex"])];

const SPAWNERS = /from\s+["'](?:node:)?child_process["']|require\(\s*["'](?:node:)?child_process["']\s*\)|from\s+["']node-pty["']|require\(\s*["']node-pty["']\s*\)|\butilityProcess\b/;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx|js|cjs|mjs)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name) && !/(^|\/)testing\.ts$/.test(p)) out.push(p);
  }
  return out;
}

/** A second launch path in `text`: it can spawn and names a harness command as a whole literal. */
export function secondPath(text: string): string[] {
  if (!SPAWNERS.test(text)) return [];
  return HARNESS_COMMANDS.filter((c) => new RegExp(`(["'\`])${c.replace(/[-.]/g, "\\$&")}\\1`).test(text));
}

test("the 2.1 runner and its test are deleted", () => {
  assert.equal(fs.existsSync(path.join(SRC, "main/agents/runner.ts")), false);
  assert.equal(fs.existsSync(path.join(SRC, "main/agents/runner.test.ts")), false);
});

test("no file under desktop/src starts a harness outside T's launcher", () => {
  const hits: string[] = [];
  for (const f of sources(SRC)) {
    const rel = path.relative(SRC, f).split(path.sep).join("/");
    if (LAUNCHER.some((d) => rel.startsWith(d))) continue;
    const found = secondPath(fs.readFileSync(f, "utf8"));
    if (found.length > 0) hits.push(`${rel}: ${found.join(", ")}`);
  }
  assert.deepEqual(hits, []);
});

test("the check catches a runner-shaped file and passes an ordinary one", () => {
  assert.deepEqual(secondPath(`import { spawn } from "node:child_process";\nspawn("claude", ["-p", prompt]);`), ["claude"]);
  assert.deepEqual(secondPath(`const { execFile } = require("child_process");\nexecFile('codex', ["exec"]);`), ["codex"]);
  assert.deepEqual(secondPath(`import * as pty from "node-pty";\npty.spawn(\`gemini\`, []);`), ["gemini"]);
  assert.deepEqual(secondPath(`import { spawn } from "node:child_process";\nspawn("git", ["status"]); // claude is a word here`), []);
  assert.deepEqual(secondPath(`const label = "claude";`), []);
});
