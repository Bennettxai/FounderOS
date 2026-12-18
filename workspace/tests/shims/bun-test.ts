/**
 * `bun:test` for the vendored Paradev tests (src/vendor/paradev/panes), which
 * were written for `bun test`. Vitest has the same describe/it/expect; Bun's
 * `mock` is Vitest's `vi.fn` and its `spyOn` is `vi.spyOn`. Aliased in
 * vitest.config.mts and tsconfig.json (scripts/paradev-aliases.ts), so those
 * test files run here unedited.
 */
import { vi } from 'vitest';

export { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, test } from 'vitest';

export const mock = vi.fn;
export const spyOn = vi.spyOn;
