import { defineConfig } from 'vitest/config';
import { GLASS_ALIASES, PARADEV_ALIASES, TEST_ALIASES } from './scripts/paradev-aliases';

// desktop/ tests only: pure modules under src/, run in plain Node. Nothing
// here loads Electron or node-pty; `npm run smoke` covers the real app.
//
// The second pattern runs Paradev's own tests for the vendored pane engine
// (written for `bun test`; `bun:test` is aliased to a Vitest shim), so the
// engine is checked in this tree and not only upstream.
export default defineConfig({
  resolve: { alias: [...PARADEV_ALIASES, ...GLASS_ALIASES, ...TEST_ALIASES] },
  test: {
    include: ['tests/**/*.test.ts', 'src/vendor/paradev/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
});
