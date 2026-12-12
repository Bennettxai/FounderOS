// T-12 (D46): one terminal engine. Only the PTY daemon loads node-pty; main,
// the preloads and everything else spawn no PTY. fos:local-pty:* runs on the
// daemon through the installed core.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const src = path.resolve(__dirname, "../..");

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx|js|cjs|mjs)$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

const LOADS = /(?:from\s+["']node-pty["']|require\(\s*["']node-pty["']\s*\)|import\(\s*["']node-pty["']\s*\))/;

test("only the daemon imports the PTY spawner", () => {
  const loaders = sources(src)
    .filter((f) => {
      const code = fs
        .readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*)/.test(l))
        .join("\n");
      return LOADS.test(code.replace(/import type[^;]+;/g, ""));
    })
    .map((f) => path.relative(src, f));
  assert.deepEqual(loaders, ["main/pty-daemon/Pty/Pty.ts"]);
});

test("main's PTY core is the installed daemon core, with no spawner of its own", () => {
  const mgr = fs.readFileSync(path.join(src, "main/terminal/pty-manager.ts"), "utf8");
  assert.doesNotMatch(mgr, /require\(|from "node-pty"/);
  const setup = fs.readFileSync(path.join(src, "main/terminals/setup.ts"), "utf8");
  assert.match(setup, /installPtyCore\(daemonPtyCore\(engine\)\)/);
  const w13 = fs.readFileSync(path.join(src, "main/operator/setup.ts"), "utf8");
  assert.match(w13, /core: ptyCore/);
});
