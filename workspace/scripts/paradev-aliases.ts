/**
 * Where the vendored Paradev files' own import specifiers point. The files in
 * src/vendor/paradev are kept as Paradev wrote them, so they still import
 * `@superset/panes`, `@superset/ui/button` and `@lingui/react/macro`; this one
 * table tells Vite (vite.renderer.config.ts), Vitest (vitest.config.mts) and
 * TypeScript (the `paths` in tsconfig.json) which file each name means.
 * tests/paradev-aliases.test.ts fails if tsconfig.json drifts from it.
 *
 * The `@superset/ui` rows repeat the `exports` map of Paradev's
 * packages/ui/package.json for the files we took. A `*` stands for one path
 * segment. Order matters: the first row that matches wins, so the catch-all
 * `@superset/ui/*` row stays last among its siblings.
 */
import path from 'node:path';

const DESKTOP = path.resolve(__dirname, '..');
const UI = 'src/vendor/paradev/ui';

/** specifier pattern → file, relative to desktop/. */
const TABLE: ReadonlyArray<readonly [string, string]> = [
  ['@superset/panes', 'src/vendor/paradev/panes/index.ts'],
  ['@superset/ui/utils', `${UI}/lib/utils.ts`],
  ['@superset/ui/lib/*', `${UI}/lib/*.ts`],
  ['@superset/ui/hooks/*', `${UI}/hooks/*.ts`],
  ['@superset/ui/overflow-fade-container', `${UI}/components/overflow-fade/OverflowFadeContainer/index.ts`],
  ['@superset/ui/overflow-fade-text', `${UI}/components/overflow-fade/OverflowFadeText/index.ts`],
  ['@superset/ui/*', `${UI}/components/ui/*.tsx`],
  // Our stand-in for lingui's compile-time macro (English text, as written).
  ['@lingui/react/macro', 'src/renderer/paradev/lingui-macro.tsx'],
];

/**
 * The FounderOS Glass kit (src/vendor/founderos-glass) is kept as it was
 * installed into FounderOS 2.0, so its files import each other through
 * shadcn's `@/` names. Ours import the kit through the same names.
 */
const GLASS = 'src/vendor/founderos-glass';
const GLASS_TABLE: ReadonlyArray<readonly [string, string]> = [
  ['@/components/ui/*', `${GLASS}/components/ui/*.tsx`],
  ['@/hooks/*', `${GLASS}/hooks/*.ts`],
  ['@/lib/*', `${GLASS}/lib/*.ts`],
];

/** Paradev's own tests are written for `bun test`; under Vitest that import is a small shim. */
const TEST_TABLE: ReadonlyArray<readonly [string, string]> = [['bun:test', 'tests/shims/bun-test.ts']];

export type Alias = { find: RegExp; replacement: string };

function toAlias([pattern, file]: readonly [string, string]): Alias {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\/]/g, '\\$&').replace('*', '([^/]+)');
  return { find: new RegExp(`^${escaped}$`), replacement: path.join(DESKTOP, file.replace('*', '$1')) };
}

/** For `resolve.alias` in Vite and Vitest. */
export const PARADEV_ALIASES: readonly Alias[] = TABLE.map(toAlias);

/** For `resolve.alias` in Vite and Vitest: the glass kit's `@/` imports. */
export const GLASS_ALIASES: readonly Alias[] = GLASS_TABLE.map(toAlias);

/** Extra aliases only the test run needs. */
export const TEST_ALIASES: readonly Alias[] = TEST_TABLE.map(toAlias);

/** The file an import specifier resolves to, or null when no alias covers it. */
export function resolveGlassAlias(specifier: string): string | null {
  for (const alias of GLASS_ALIASES) {
    if (alias.find.test(specifier)) return specifier.replace(alias.find, alias.replacement);
  }
  return null;
}

/** The file an import specifier resolves to, or null when no alias covers it. */
export function resolveParadevAlias(specifier: string): string | null {
  for (const alias of PARADEV_ALIASES) {
    if (alias.find.test(specifier)) return specifier.replace(alias.find, alias.replacement);
  }
  return null;
}

/** What `compilerOptions.paths` in tsconfig.json has to be. */
export function tsconfigPaths(): Record<string, string[]> {
  return Object.fromEntries([...TABLE, ...GLASS_TABLE, ...TEST_TABLE].map(([pattern, file]) => [pattern, [`./${file}`]]));
}
