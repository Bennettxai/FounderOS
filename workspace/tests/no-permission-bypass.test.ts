import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * The Claude and Codex presets, and the BUILD chat, launch plain `claude` and
 * `codex`. Other terminal apps ship presets that skip every permission check;
 * none of those flags may appear anywhere in this package. This file is the
 * one place that spells them out, so the scan skips it.
 */
const BANNED = [
  '--dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox',
  '--yolo',
  'bypassPermissions',
];

const DESKTOP = join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.vite', 'out', 'dist', '.git']);
// Smoke output (PNGs, a throwaway browser profile) goes in smoke-* folders.
const skip = (name: string) => SKIP_DIRS.has(name) || name.startsWith('smoke-');
const SELF = relative(DESKTOP, __filename);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!skip(name)) walk(full, out);
    } else {
      out.push(relative(DESKTOP, full));
    }
  }
  return out;
}

describe('no permission-bypass flags in desktop/', () => {
  const files = walk(DESKTOP).filter((f) => f !== SELF);

  test('the scan covers src/ and the package files', () => {
    expect(files).toContain(join('src', 'shared', 'presets.ts'));
    expect(files).toContain(join('src', 'main', 'chat', 'args.ts'));
    expect(files).toContain('package.json');
    expect(files.filter((f) => f.startsWith('src')).length).toBeGreaterThan(10);
  });

  test('no file names one', () => {
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(join(DESKTOP, f), 'latin1');
      for (const flag of BANNED) if (text.includes(flag)) hits.push(`${f}: ${flag}`);
    }
    expect(hits).toEqual([]);
  });
});
