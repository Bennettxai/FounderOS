import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * The agent-orchestration server that used to run the agent board is banned
 * for good (2026-12-10): its npm package, env vars, board API, instance
 * directories, adapters and skills, and any data or fixtures taken from it.
 * No tracked file may name it again, in code, tests, docs, config or a file
 * path, and that includes the icon that shares its name.
 *
 * The pattern is assembled at runtime so this file never matches itself.
 */
const BANNED = new RegExp('paper' + 'clip', 'i');

const ROOT = path.resolve(__dirname, '..');

/** Every tracked path that is a file in the working tree (a deleted one holds nothing). */
function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter((file) => {
      if (!file) return false;
      try {
        return statSync(path.join(ROOT, file)).isFile();
      } catch {
        return false;
      }
    });
}

/** Each path that names it, and each line that does, as `path:line: text`. */
function mentions(files: readonly string[], read: (file: string) => string): string[] {
  const hits: string[] = [];
  for (const file of files) {
    if (BANNED.test(file)) hits.push(`${file} (path)`);
    read(file)
      .split('\n')
      .forEach((line, i) => {
        if (!BANNED.test(line)) return;
        const text = line.trim().replace(/[^\x20-\x7e]/g, '?').slice(0, 160);
        hits.push(`${file}:${i + 1}: ${text}`);
      });
  }
  return hits;
}

describe('the banned orchestration server stays out of the repo', () => {
  const files = trackedFiles();

  test('the scan covers every tracked file, this one included', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files).toEqual(expect.arrayContaining(['package.json', 'tests/banned-orchestrator.test.ts']));
  });

  test('a hit in any case is reported by path and line, and so is a path that names it', () => {
    const name = 'Paper' + 'Clip';
    const fake: Record<string, string> = { 'a.md': `ok\nthe ${name} board\n`, [`docs/${name}.md`]: 'clean\n' };
    expect(mentions(Object.keys(fake), (file) => fake[file])).toEqual([`a.md:2: the ${name} board`, `docs/${name}.md (path)`]);
  });

  test('no tracked file names it, in its path or anywhere in its bytes', () => {
    // latin1 maps every byte to one character, so binaries are scanned too
    const hits = mentions(files, (file) => readFileSync(path.join(ROOT, file)).toString('latin1'));
    expect(hits, `${hits.length} mentions:\n${hits.join('\n')}`).toEqual([]);
  });
});
