import adapter from '@sveltejs/adapter-static';

// FounderOS patch (a), W13-22: the SPA is served at /canopy/ by FounderOS's
// server (src/lib/api/base.ts). CANOPY_BASE_PATH='' builds it for "/" again.
/** @type {'' | `/${string}`} */
export const basePath = /** @type {'' | `/${string}`} */ (
  process.env.CANOPY_BASE_PATH ?? '/canopy'
);

/** @type {import('@sveltejs/kit').Config} */
const config = {
  compilerOptions: {
    // Force runes mode for the project, except for libraries. Can be removed in svelte 6.
    runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true),
  },
  kit: { adapter: adapter({ fallback: 'index.html' }), paths: { base: basePath } },
};

export default config;
