import { describe, expect, test } from 'vitest';
import { candidateDirs, findBinary, parsePathProbe, pathProbeArgs } from '../src/main/shell-path';

describe('the login-shell PATH probe', () => {
  test('asks an interactive login shell to print PATH between markers', () => {
    const args = pathProbeArgs();
    expect(args.slice(0, 3)).toEqual(['-l', '-i', '-c']);
    expect(args[3]).toContain('$PATH');
  });

  test('parses PATH out of noisy shell output', () => {
    const [, , , script] = pathProbeArgs();
    const marker = script!.match(/"(\w+)\$PATH(\w+)"/)!;
    const out = `Last login: today\nwelcome!\n${marker[1]}/a/bin:/b/bin${marker[2]}\n`;
    expect(parsePathProbe(out)).toBe('/a/bin:/b/bin');
  });

  test('null when the markers are missing or empty', () => {
    expect(parsePathProbe('nothing here')).toBeNull();
    const [, , , script] = pathProbeArgs();
    const marker = script!.match(/"(\w+)\$PATH(\w+)"/)!;
    expect(parsePathProbe(`${marker[1]}${marker[2]}`)).toBeNull();
  });
});

describe('candidateDirs', () => {
  test('PATH first, then the usual install places, without duplicates or relative entries', () => {
    const dirs = candidateDirs('/x/bin:relative:/opt/homebrew/bin::/x/bin', '/Users/b');
    expect(dirs[0]).toBe('/x/bin');
    expect(dirs).toContain('/Users/b/.local/bin');
    expect(dirs).toContain('/opt/homebrew/bin');
    expect(dirs).not.toContain('relative');
    expect(dirs).not.toContain('');
    expect(new Set(dirs).size).toBe(dirs.length);
  });

  test('works with no PATH at all', () => {
    expect(candidateDirs(undefined, '/Users/b')).toContain('/Users/b/.local/bin');
  });
});

describe('findBinary', () => {
  test('returns the first executable match in order', () => {
    const exe = new Set(['/b/claude', '/c/claude']);
    expect(findBinary('claude', ['/a', '/b', '/c'], (p) => exe.has(p))).toBe('/b/claude');
  });

  test('null when nothing matches', () => {
    expect(findBinary('claude', ['/a'], () => false)).toBeNull();
  });
});
