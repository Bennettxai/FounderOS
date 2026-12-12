#!/usr/bin/env node
// Loads every native module the desktop app ships and exercises it once.
// Run it under Electron's own Node (`npm run check:native` sets
// ELECTRON_RUN_AS_NODE=1) so it proves the binaries match Electron's ABI,
// not just the system Node's. Exits non-zero if any module fails.
const path = require("node:path");

const desktopDir = path.resolve(__dirname, "..");
const load = (name) => require(path.join(desktopDir, "node_modules", name));

const checks = {
  "better-sqlite3": () => {
    const Database = load("better-sqlite3");
    const db = new Database(":memory:");
    const { v } = db.prepare("select sqlite_version() as v").get();
    db.close();
    return `sqlite ${v}`;
  },
  "node-pty": () => {
    const pty = load("node-pty");
    const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const child = pty.spawn(shell, [], { cols: 80, rows: 24 });
    const pid = child.pid;
    child.kill();
    return `spawned ${shell} (pid ${pid})`;
  },
  canvas: () => {
    const { createCanvas } = load("canvas");
    const png = createCanvas(4, 4).toBuffer("image/png");
    return `${png.length} byte png`;
  },
};

const runtime = process.versions.electron
  ? `Electron ${process.versions.electron} (Node ${process.versions.node}, ABI ${process.versions.modules})`
  : `Node ${process.versions.node} (ABI ${process.versions.modules})`;
console.log(`native modules under ${runtime}`);

let failed = 0;
for (const [name, check] of Object.entries(checks)) {
  try {
    console.log(`  ok    ${name}: ${check()}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}: ${error && error.message ? error.message : error}`);
  }
}
// node-pty keeps a handle open briefly after kill; exit explicitly.
setTimeout(() => process.exit(failed ? 1 : 0), 100);
