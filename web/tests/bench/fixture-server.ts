/**
 * C-01, C-03: the perf-canvas fixture origin, started by playwright.config.ts
 * as `node tests/bench/fixture-server.ts` (Node strips the types). It serves
 * the iframe pages and the two streams on localhost:5393, a different site
 * from the app's 127.0.0.1:5394, so every fixture iframe gets its own
 * renderer process.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error: a plain .mjs script with no types
import { writeMedia } from '../fixtures/canvas/make-canvas-fixtures.mjs';
import { readDesktopFrames, startFixtureServer } from './stream-fakes.ts';

const port = Number(process.env.FOS_E2E_CANVAS_FIXTURE_PORT || 5393);
const media = process.env.FOS_CANVAS_MEDIA || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../node_modules/.cache/fos-canvas-media');

// prepare.mjs makes the media first; a fixture server started alone makes it itself.
if (!existsSync(path.join(media, 'desktop'))) writeMedia(media);
const srv = await startFixtureServer({ port, hosts: ['127.0.0.1', '::1'], frames: readDesktopFrames(media) });
console.log(`canvas fixture origin on http://localhost:${srv.port}`);
const stop = () => void srv.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
