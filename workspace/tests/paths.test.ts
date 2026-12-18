import { describe, expect, test } from 'vitest';
import { cwdFor, defaultRepoPath, expandHome, resolveChatCwd, resolveRepoPath } from '../src/main/paths';

const HOME = '/Users/b';
const REPO = '/Users/b/Projects/FounderOS';
const dirs = (...existing: string[]) => (p: string) => existing.includes(p);

describe('expandHome', () => {
  test('expands ~ and ~/', () => {
    expect(expandHome('~', HOME)).toBe(HOME);
    expect(expandHome('~/code/x', HOME)).toBe('/Users/b/code/x');
    expect(expandHome('/abs', HOME)).toBe('/abs');
    expect(expandHome('~other', HOME)).toBe('~other');
  });
});

describe('resolveRepoPath (the FounderOS checkout)', () => {
  test('defaults to the checkout in ~/Projects', () => {
    expect(defaultRepoPath(HOME)).toBe(REPO);
    expect(resolveRepoPath({}, HOME, dirs(REPO))).toBe(REPO);
  });

  test('FOUNDEROS_REPO wins when it is a directory', () => {
    expect(resolveRepoPath({ FOUNDEROS_REPO: '~/code/bos' }, HOME, dirs(REPO, '/Users/b/code/bos'))).toBe(
      '/Users/b/code/bos',
    );
  });

  test('a missing FOUNDEROS_REPO falls back to the default', () => {
    expect(resolveRepoPath({ FOUNDEROS_REPO: '/nope' }, HOME, dirs(REPO))).toBe(REPO);
  });

  test('null when there is no checkout at all', () => {
    expect(resolveRepoPath({}, HOME, dirs())).toBeNull();
  });
});

describe('resolveChatCwd', () => {
  test('defaults to the repo', () => {
    expect(resolveChatCwd({}, REPO, HOME, dirs(REPO))).toBe(REPO);
  });

  test('FOUNDEROS_CHAT_CWD overrides it when it is a directory', () => {
    expect(resolveChatCwd({ FOUNDEROS_CHAT_CWD: '~/work' }, REPO, HOME, dirs(REPO, '/Users/b/work'))).toBe('/Users/b/work');
    expect(resolveChatCwd({ FOUNDEROS_CHAT_CWD: '/nope' }, REPO, HOME, dirs(REPO))).toBe(REPO);
  });

  test('home when there is no repo', () => {
    expect(resolveChatCwd({}, null, HOME, dirs())).toBe(HOME);
  });
});

describe('cwdFor (the HOME / REPO quick pick)', () => {
  test('maps the choice to a directory, repo falling back to home', () => {
    expect(cwdFor('home', { home: HOME, repoPath: REPO })).toBe(HOME);
    expect(cwdFor('repo', { home: HOME, repoPath: REPO })).toBe(REPO);
    expect(cwdFor('repo', { home: HOME, repoPath: null })).toBe(HOME);
  });
});
