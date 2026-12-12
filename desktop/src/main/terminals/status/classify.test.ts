// T-36: status from PTY signals.

import assert from "node:assert/strict";
import test from "node:test";
import { NotifyScanner, parseForegroundTable, RULES, StatusClassifier } from "./classify";

const W = RULES.workingWindowMs;

test("bell needs attention", () => {
  const c = new StatusClassifier({ harness: "claude" });
  assert.equal(c.output("hello\r\n", 0), "idle");
  assert.equal(c.output("done\x07", 10), "needs_attention");
  // A BEL that ends an OSC (a title, a prompt mark) is not a bell.
  const d = new StatusClassifier();
  assert.equal(d.output("\x1b]0;my title\x07\x1b]133;A\x07$ ", 0), "idle");
});

test("OSC 9 and 777", () => {
  const s = new NotifyScanner();
  assert.deepEqual(s.scan("\x1b]9;Build finished\x07"), ["osc9"]);
  assert.deepEqual(s.scan("\x1b]777;notify;Claude;Needs input\x1b\\"), ["osc777"]);
  // Split across chunks.
  assert.deepEqual(s.scan("\x1b]7"), []);
  assert.deepEqual(s.scan("77;notify;x;y"), []);
  assert.deepEqual(s.scan("\x07"), ["osc777"]);
  // Other OSCs are not notifications.
  assert.deepEqual(s.scan("\x1b]8;;https://x\x07link\x1b]8;;\x07"), []);
  const c = new StatusClassifier({ harness: "codex" });
  assert.equal(c.output("\x1b]9;Approve?\x07", 0), "needs_attention");
});

test("8 s quiet after working is finished", () => {
  const c = new StatusClassifier({ harness: "claude" });
  c.foreground(["claude"], 0);
  assert.equal(c.output("thinking...", 100), "working");
  assert.equal(c.evaluate(100 + W - 1), "working");
  assert.equal(c.evaluate(100 + W), "finished");
  // It stays finished (no focus) even later.
  assert.equal(c.evaluate(100 + W * 10), "finished");
  // More output puts it back to working.
  assert.equal(c.output("again", 100 + W * 10), "working");
  // A timer alone never makes anything working: no harness in the foreground.
  const shell = new StatusClassifier({ harness: "claude" });
  assert.equal(shell.output("ls output", 0), "idle");
  assert.equal(shell.evaluate(W * 2), "idle");
});

test("focus clears", () => {
  const c = new StatusClassifier({ harness: "claude" });
  c.foreground(["claude"], 0);
  c.output("x", 0);
  assert.equal(c.evaluate(W), "finished");
  assert.equal(c.focus(W + 1), "idle");
  const b = new StatusClassifier();
  b.output("\x07", 0);
  assert.equal(b.current, "needs_attention");
  assert.equal(b.focus(1), "idle");
  // A bell after focus needs attention again.
  assert.equal(b.output("\x07", 2), "needs_attention");
});

test("non-zero exit", () => {
  const c = new StatusClassifier({ harness: "claude" });
  c.foreground(["claude"], 0);
  c.output("work", 0);
  assert.equal(c.exit(2, { session: false }, 10), "needs_attention");
  const ok = new StatusClassifier({ harness: "claude" });
  ok.foreground(["claude"], 0);
  ok.output("work", 0);
  assert.equal(ok.exit(0, { session: false }, 10), "finished");
  // The harness leaving the foreground after work is finished, too.
  const gone = new StatusClassifier({ harness: "claude" });
  gone.foreground(["claude"], 0);
  gone.output("work", 0);
  assert.equal(gone.foreground(null, 50), "finished");
  // The session itself ending is exited.
  assert.equal(new StatusClassifier().exit(0, { session: true }, 0), "exited");
});

test("the foreground table maps each shell to its foreground group's commands", () => {
  const ps = [
    "  100   300   100 -zsh",
    "  300   300   300 /Users/x/.local/bin/claude",
    "  301   300   300 node",
    "  200   200   200 -bash",
  ].join("\n");
  const m = parseForegroundTable(ps, [100, 200, 999]);
  assert.deepEqual(m.get(100), ["claude", "node"]);
  assert.equal(m.get(200), null, "the shell is at its prompt");
  assert.equal(m.get(999), null);
});
