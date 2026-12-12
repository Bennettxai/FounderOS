#!/usr/bin/env node
/**
 * C-01, C-33 to C-35: the perf-canvas build, run by playwright.config.ts
 * before `vite preview` serves it on 127.0.0.1:5394.
 *
 * 1. The app's production build with the test hooks (VITE_FOS_TEST_HOOKS=1,
 *    from the webServer env) into the perf-canvas folder, never web/dist.
 *    It carries the engine's perf page at /__canvas-engine
 *    (web/src/canvas/testing/bench.tsx).
 * 2. The fixtures and media (make-canvas-fixtures.mjs) into
 *    <folder>/__canvas-fixtures/.
 *
 * (The P0 prototype this also built was deleted by C-35.)
 *
 * Usage: node tests/bench/prepare-canvas.mjs <folder>   (from web/)
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '../..');
const out = path.resolve(WEB, process.argv[2] ?? 'node_modules/.cache/fos-canvas-dist');
const media = path.join(WEB, 'node_modules/.cache/fos-canvas-media');
const run = (cmd, args, cwd = WEB) => execFileSync(cmd, args, { cwd, stdio: 'inherit', env: process.env });
const t0 = Date.now();

run('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'warn']);

const fx = path.join(out, '__canvas-fixtures');
mkdirSync(fx, { recursive: true });
run('node', [path.join(WEB, 'tests/fixtures/canvas/make-canvas-fixtures.mjs'), '--out', fx, '--media', media]);
for (const f of readdirSync(media)) if (f.endsWith('.mp4')) cpSync(path.join(media, f), path.join(fx, f));

console.log(`perf-canvas build ready in ${out} (${Math.round((Date.now() - t0) / 1000)} s)`);
