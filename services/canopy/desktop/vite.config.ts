import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { basePath } from './svelte.config.js';

/**
 * FounderOS patch (a), W13-22: every `$app/navigation` import in src/ goes
 * through src/lib/fos/navigation.ts, which prefixes paths.base to the
 * root-absolute app paths upstream passes to goto() and friends. The shim
 * itself keeps SvelteKit's module.
 */
function baseNavigation(): Plugin {
  return {
    name: 'fos-canopy-base-navigation',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!file.includes('/src/') || file.includes('/src/lib/fos/')) return null;
      if (!/\.(svelte|ts|js)$/.test(file) || !code.includes('$app/navigation')) return null;
      return {
        code: code.replace(/(['"])\$app\/navigation\1/g, "'$lib/fos/navigation'"),
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [baseNavigation(), tailwindcss(), sveltekit()],
  define: { __CANOPY_BASE_PATH__: JSON.stringify(basePath) },
  test: {
    expect: { requireAssertions: true },
    projects: [
      {
        extends: './vite.config.ts',
        test: {
          name: 'server',
          environment: 'node',
          setupFiles: ['./src/test-setup.ts'],
          include: ['src/**/*.{test,spec}.{js,ts}'],
          exclude: ['src/**/*.svelte.{test,spec}.{js,ts}'],
        },
      },
    ],
  },
});
