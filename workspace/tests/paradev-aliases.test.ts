import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';
import { PARADEV_ALIASES, resolveGlassAlias, resolveParadevAlias, TEST_ALIASES, tsconfigPaths } from '../scripts/paradev-aliases';

/**
 * The vendored Paradev files keep their own import specifiers
 * (`@superset/panes`, `@superset/ui/button`, `@lingui/react/macro`). One table
 * in scripts/paradev-aliases.ts maps them to files; Vite, Vitest and
 * tsconfig.json all have to agree with it.
 */
const DESKTOP = join(__dirname, '..');
const rel = (spec: string) => {
  const hit = resolveParadevAlias(spec);
  return hit === null ? null : relative(DESKTOP, hit);
};

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe('Paradev import aliases', () => {
  test('the engine and the UI kit resolve the way their package exports do', () => {
    expect(rel('@superset/panes')).toBe('src/vendor/paradev/panes/index.ts');
    expect(rel('@superset/ui/utils')).toBe('src/vendor/paradev/ui/lib/utils.ts');
    expect(rel('@superset/ui/button')).toBe('src/vendor/paradev/ui/components/ui/button.tsx');
    expect(rel('@superset/ui/context-menu')).toBe('src/vendor/paradev/ui/components/ui/context-menu.tsx');
    expect(rel('@superset/ui/lib/header-controls')).toBe('src/vendor/paradev/ui/lib/header-controls.ts');
    expect(rel('@superset/ui/hooks/use-run-after-menu-close')).toBe('src/vendor/paradev/ui/hooks/use-run-after-menu-close.ts');
    expect(rel('@superset/ui/overflow-fade-container')).toBe(
      'src/vendor/paradev/ui/components/overflow-fade/OverflowFadeContainer/index.ts',
    );
    expect(rel('@superset/ui/overflow-fade-text')).toBe('src/vendor/paradev/ui/components/overflow-fade/OverflowFadeText/index.ts');
  });

  test('the lingui macro resolves to our stand-in', () => {
    expect(rel('@lingui/react/macro')).toBe('src/renderer/paradev/lingui-macro.tsx');
  });

  test('anything else is left alone', () => {
    expect(rel('react')).toBeNull();
    expect(rel('@superset/panes/deep')).toBeNull();
    expect(rel('@superset/uikit')).toBeNull();
    expect(rel('@lingui/react')).toBeNull();
  });

  test('every aliased import under src/ lands on a file that exists', () => {
    const specs = new Map<string, string>();
    for (const file of sources(join(DESKTOP, 'src'))) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/from\s+["'](@superset\/[^"']+|@lingui\/[^"']+)["']/g)) {
        specs.set(m[1]!, relative(DESKTOP, file));
      }
    }
    // The vendored engine is there, and it does import through these names.
    expect(specs.has('@superset/ui/utils')).toBe(true);
    expect(specs.has('@lingui/react/macro')).toBe(true);
    const broken: string[] = [];
    for (const [spec, from] of specs) {
      const hit = resolveParadevAlias(spec);
      if (hit === null || !existsSync(hit)) broken.push(`${spec} (imported by ${from})`);
    }
    expect(broken).toEqual([]);
  });

  test('tsconfig.json carries the same table, so tsc and Vite resolve alike', () => {
    const tsconfig = JSON.parse(readFileSync(join(DESKTOP, 'tsconfig.json'), 'utf8')) as {
      compilerOptions: { paths?: Record<string, string[]> };
    };
    expect(tsconfig.compilerOptions.paths).toEqual(tsconfigPaths());
  });

  test('a specific alias always comes before the catch-all it would otherwise fall into', () => {
    const finds = PARADEV_ALIASES.map((a) => String(a.find));
    const catchAll = finds.findIndex((f) => f.includes('ui\\/([^/]+)$'));
    expect(catchAll).toBeGreaterThan(-1);
    for (const specific of ['ui\\/utils$', 'overflow-fade-container$', 'overflow-fade-text$']) {
      const at = finds.findIndex((f) => f.includes(specific));
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(catchAll);
    }
  });

  test("the vendored tests' bun:test import points at the Vitest shim", () => {
    expect(TEST_ALIASES.map((a) => relative(DESKTOP, a.replacement))).toEqual(['tests/shims/bun-test.ts']);
    expect(existsSync(TEST_ALIASES[0]!.replacement)).toBe(true);
    expect('bun:test').toMatch(TEST_ALIASES[0]!.find);
  });
});

describe('FounderOS Glass import aliases', () => {
  const GLASS = join(DESKTOP, 'src', 'vendor', 'founderos-glass');

  test("the kit's own `@/` names resolve inside the vendored kit", () => {
    expect(relative(DESKTOP, resolveGlassAlias('@/components/ui/button')!)).toBe('src/vendor/founderos-glass/components/ui/button.tsx');
    expect(relative(DESKTOP, resolveGlassAlias('@/lib/utils')!)).toBe('src/vendor/founderos-glass/lib/utils.ts');
    expect(relative(DESKTOP, resolveGlassAlias('@/hooks/use-indicator')!)).toBe('src/vendor/founderos-glass/hooks/use-indicator.ts');
    expect(resolveGlassAlias('@/components/app-shell')).toBeNull();
    expect(resolveGlassAlias('react')).toBeNull();
  });

  test('every `@/` import under src/ lands on a kit file that exists', () => {
    const broken: string[] = [];
    let seen = 0;
    for (const file of sources(join(DESKTOP, 'src'))) {
      for (const m of readFileSync(file, 'utf8').matchAll(/from\s+["'](@\/[^"']+)["']/g)) {
        seen++;
        const hit = resolveGlassAlias(m[1]!);
        if (hit === null || !existsSync(hit)) broken.push(`${m[1]} (imported by ${relative(DESKTOP, file)})`);
      }
    }
    expect(seen).toBeGreaterThan(20);
    expect(broken).toEqual([]);
  });

  test('every kit file keeps its copyright line, and the kit is listed in the notices as not open source', () => {
    const missing: string[] = [];
    const all = [...sources(GLASS), join(GLASS, 'styles', 'glass-base.css'), join(GLASS, 'styles', 'glass-motion.css')];
    expect(all.length).toBe(27);
    for (const file of all) {
      if (!readFileSync(file, 'utf8').slice(0, 400).includes('© 2026 Brody Glanville. All rights reserved.')) {
        missing.push(relative(DESKTOP, file));
      }
    }
    expect(missing).toEqual([]);
    const notices = readFileSync(join(DESKTOP, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    expect(notices).toContain('src/vendor/founderos-glass/');
    expect(notices).toMatch(/FounderOS Glass[\s\S]*not open source/);
    expect(existsSync(join(GLASS, 'README.md'))).toBe(true);
  });
});
