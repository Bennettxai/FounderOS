import { describe, expect, test } from 'vitest';
import { buildPtyEnv, stripRuntimeEnv } from '../src/main/pty/env';

const BASE = {
  HOME: '/Users/b',
  USER: 'b',
  PATH: '/opt/homebrew/bin:/usr/bin:/bin',
  SSH_AUTH_SOCK: '/tmp/ssh.sock',
  CLAUDE_CONFIG_DIR: '/Users/b/.claude-personal',
  LANG: 'en_GB.UTF-8',
  // Electron and the npm script that launched the app
  ELECTRON_RUN_AS_NODE: '1',
  ELECTRON_NO_ATTACH_CONSOLE: 'true',
  NODE_OPTIONS: '--inspect',
  NODE_ENV: 'development',
  npm_lifecycle_event: 'start',
  npm_config_prefix: '/x',
  VITE_DEV_SERVER_URL: 'http://localhost:5173',
  // a Claude Code session that launched the app
  CLAUDECODE: '1',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  // another terminal app that launched the app
  SUPERSET_TERMINAL_ID: 't1',
  SUPERSET_HOME_DIR: '/Users/b/.superset',
  TERM_PROGRAM: 'iTerm.app',
  TERM_PROGRAM_VERSION: '3.5',
  ITERM_SESSION_ID: 'w0t0p0',
  LC_TERMINAL: 'iTerm2',
  TERM: 'dumb',
  UNSET: undefined,
};

describe('stripRuntimeEnv', () => {
  const env = stripRuntimeEnv(BASE);

  test("drops the app's own runtime variables", () => {
    for (const k of [
      'ELECTRON_RUN_AS_NODE',
      'ELECTRON_NO_ATTACH_CONSOLE',
      'NODE_OPTIONS',
      'NODE_ENV',
      'npm_lifecycle_event',
      'npm_config_prefix',
      'VITE_DEV_SERVER_URL',
    ]) {
      expect(env, k).not.toHaveProperty(k);
    }
  });

  test('drops the identity of whatever launched the app', () => {
    for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'SUPERSET_TERMINAL_ID', 'SUPERSET_HOME_DIR', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'ITERM_SESSION_ID', 'LC_TERMINAL']) {
      expect(env, k).not.toHaveProperty(k);
    }
  });

  test("keeps the user's own environment", () => {
    expect(env).toMatchObject({
      HOME: '/Users/b',
      USER: 'b',
      PATH: '/opt/homebrew/bin:/usr/bin:/bin',
      SSH_AUTH_SOCK: '/tmp/ssh.sock',
      CLAUDE_CONFIG_DIR: '/Users/b/.claude-personal',
    });
    expect(env).not.toHaveProperty('UNSET');
  });
});

describe('buildPtyEnv', () => {
  test('describes a 256-colour truecolor xterm running the chosen shell', () => {
    const env = buildPtyEnv(BASE, { shell: '/bin/zsh', cwd: '/Users/b' });
    expect(env.TERM).toBe('xterm-256color');
    expect(env.COLORTERM).toBe('truecolor');
    expect(env.SHELL).toBe('/bin/zsh');
    expect(env.PWD).toBe('/Users/b');
    expect(env.LANG).toBe('en_GB.UTF-8');
    expect(env).not.toHaveProperty('CLAUDECODE');
  });

  test('forces a UTF-8 locale when there is none', () => {
    expect(buildPtyEnv({ ...BASE, LANG: 'C' }, { shell: '/bin/zsh', cwd: '/' }).LANG).toBe('en_US.UTF-8');
    expect(buildPtyEnv({ ...BASE, LANG: undefined }, { shell: '/bin/zsh', cwd: '/' }).LANG).toBe('en_US.UTF-8');
  });
});
