import { describe, expect, test } from 'vitest';
import { ago, hostOf, timeOfDay, tildify, workspaceLabel } from '../src/renderer/format';

test('workspace rows with an icon omit the generic laptop prefix but preserve meaningful names', () => {
  expect(workspaceLabel('💻 Shortform')).toBe('Shortform');
  expect(workspaceLabel('💻️  X Posts')).toBe('X Posts');
  expect(workspaceLabel('🚀 Launch')).toBe('🚀 Launch');
  expect(workspaceLabel('💻')).toBe('💻');
  expect(workspaceLabel('My 💻 workspace')).toBe('My 💻 workspace');
});

describe('tildify', () => {
  test('shortens paths under home', () => {
    expect(tildify('/Users/b', '/Users/b')).toBe('~');
    expect(tildify('/Users/b/Desktop/FounderOS/FounderOS', '/Users/b')).toBe('~/Desktop/FounderOS/FounderOS');
  });

  test('leaves other paths, and look-alike prefixes, alone', () => {
    expect(tildify('/opt/homebrew/bin/claude', '/Users/b')).toBe('/opt/homebrew/bin/claude');
    expect(tildify('/Users/bob/x', '/Users/b')).toBe('/Users/bob/x');
  });
});

describe('hostOf', () => {
  test('host and port of a URL, or the input when it is not one', () => {
    expect(hostOf('http://127.0.0.1:4100/finances')).toBe('127.0.0.1:4100');
    expect(hostOf('not a url')).toBe('not a url');
  });
});

describe('timeOfDay', () => {
  test('HH:MM:SS in local time, or a dash for a bad date', () => {
    const d = new Date(2026, 11, 10, 9, 5, 7);
    expect(timeOfDay(d.toISOString())).toBe('09:05:07');
    expect(timeOfDay('nope')).toBe('—');
  });
});

describe('ago', () => {
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  const at = (ms: number) => new Date(now - ms).toISOString();

  test('seconds, minutes, hours, days', () => {
    expect(ago(at(5_000), now)).toBe('now');
    expect(ago(at(59_000), now)).toBe('59s');
    expect(ago(at(4 * 60_000), now)).toBe('4m');
    expect(ago(at(3 * 3_600_000 + 10 * 60_000), now)).toBe('3h');
    expect(ago(at(2 * 86_400_000), now)).toBe('2d');
  });

  test('a time in the future (clock skew with the mini) reads as now; a bad date as a dash', () => {
    expect(ago(at(-30_000), now)).toBe('now');
    expect(ago('nope', now)).toBe('—');
  });
});
