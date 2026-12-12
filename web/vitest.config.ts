import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    environment: 'happy-dom',
    include: [
      'tests/unit/**/*.test.{ts,tsx}',
      'tests/visual/**/*.test.ts',
      'src/**/*.test.{ts,tsx}',
      // W16: the layout records' tests and the parity scripts' generator test.
      'tests/e2e/layout/**/*.test.ts',
      '../scripts/fos/parity/**/*.test.ts',
      // B-03 (spec/v3/workstreams/B-brain.md): the Instrument fixtures' generator test.
      'tests/fixtures/graph/instrument-fixtures.test.ts',
      // C-02 to C-06 (spec/v3/workstreams/C-canvas.md §4.1): the canvas benchmark's unit tests.
      'tests/fixtures/canvas/**/*.test.ts',
      'tests/bench/*.test.ts',
      'tests/e2e/canvas/**/*.test.ts',
      // S (spec/v3/workstreams/S-security.md §2): the security suites, S-H-10's bundle check first.
      'tests/security/**/*.test.ts',
    ],
    restoreMocks: true,
    unstubGlobals: true,
  },
});
