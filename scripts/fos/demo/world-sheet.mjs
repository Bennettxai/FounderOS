#!/usr/bin/env node
// Writes research/v2/demo/WORLD.md, the demo world's review sheet (W12-11).
//   node scripts/fos/demo/world-sheet.mjs [--seed 4242] [--date 2026-11-24]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const args = process.argv.slice(2);
const out = execFileSync("go", ["run", "./internal/founderos/demo/worldsheet", ...args], { cwd: path.join(ROOT, "desktop", "backend-go"), encoding: "utf8", maxBuffer: 16 << 20 });
const file = path.join(ROOT, "research", "v2", "demo", "WORLD.md");
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, out);
console.log(`wrote ${path.relative(ROOT, file)}`);
