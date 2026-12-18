// Adapted from Paradev packages/host-service/src/terminal/env-strip.ts and
// env.ts (MIT, Copyright (c) 2025-2026 Superset Inc., see
// THIRD_PARTY_NOTICES.md). Changed: denylist rewritten for an Electron app
// launched from a terminal (Electron/npm/Vite runtime keys, the launching
// terminal's identity, a parent Claude Code session); no host-service keys.

type Env = Record<string, string | undefined>;

const STRIP_EXACT = new Set([
  // Node runtime of the app itself
  'NODE_OPTIONS',
  'NODE_ENV',
  'NODE_PATH',
  'INIT_CWD',
  // A Claude Code session the app was launched from: a nested `claude` would
  // think it is running inside it.
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
  // The identity of whichever terminal launched the app. Tools read these to
  // pick features (inline images, shell integration) this terminal lacks.
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID',
  'ITERM_SESSION_ID',
  'ITERM_PROFILE',
  'LC_TERMINAL',
  'LC_TERMINAL_VERSION',
  'KITTY_WINDOW_ID',
  'KITTY_PID',
  'KITTY_PUBLIC_KEY',
  'WEZTERM_PANE',
  'WEZTERM_EXECUTABLE',
  'WEZTERM_UNIX_SOCKET',
  'ALACRITTY_WINDOW_ID',
  'ALACRITTY_SOCKET',
  'WT_SESSION',
  'WT_PROFILE_ID',
]);

const STRIP_PREFIXES = ['ELECTRON_', 'npm_', 'VITE_', 'SUPERSET_', 'PARADEV_', 'GHOSTTY_', 'VSCODE_'];

/** The user's environment minus this app's runtime and its launcher's identity. */
export function stripRuntimeEnv(base: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (STRIP_EXACT.has(key)) continue;
    if (STRIP_PREFIXES.some((p) => key.startsWith(p))) continue;
    out[key] = value;
  }
  return out;
}

const UTF8 = /utf-?8/i;

/** The environment of one terminal session. */
export function buildPtyEnv(base: Env, opts: { shell: string; cwd: string }): Record<string, string> {
  const env = stripRuntimeEnv(base);
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.SHELL = opts.shell;
  env.PWD = opts.cwd;
  if (!env.LANG || !UTF8.test(env.LANG)) env.LANG = 'en_US.UTF-8';
  return env;
}
