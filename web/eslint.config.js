import { readFileSync } from 'node:fs';
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// Files the glass library owns are linted by the library, not here.
const library = JSON.parse(readFileSync(new URL('./fos-library.json', import.meta.url), 'utf8')).files;

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      // the flicker harness's own build (W03-09)
      'dist-visual/**',
      // perf-gl's test build (W06-01)
      'dist-perf/**',
      'node_modules/**',
      'test-results/**',
      'playwright-report/**',
      'src/components/ui/**',
      'src/app/routeTree.gen.ts',
      'src/api/schema.d.ts',
      ...library,
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
    },
  },
  {
    files: ['*.config.{js,ts}', 'scripts/**', 'tests/**'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
