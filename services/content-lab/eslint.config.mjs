// @ts-check
import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * ESLint 9 flat config for the Content Lab service (`npm run lint` lints src/).
 * typescript-eslint's `recommended` set, plus the type-aware promise rules
 * (an un-awaited promise in a worker or controller is a real bug here). The
 * full `recommendedTypeChecked` set is not used: its no-unsafe-* rules flag
 * every read of Supabase / pg / Apify rows, which are untyped JSON by nature.
 */
export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      // A leading underscore marks a binding that is unused on purpose: stub
      // method parameters kept for the interface, and `{ data: _data, ...rest }`
      // used to omit a key.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
);
