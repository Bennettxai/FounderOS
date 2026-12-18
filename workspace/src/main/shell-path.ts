/**
 * Finding `claude` for the BUILD chat. An app opened from Finder gets a bare
 * PATH, so main asks the user's login shell for its PATH once (the same trick
 * terminal apps use), then searches it plus the usual install places.
 */
import path from 'node:path';

const START = '__FOUNDEROS_PATH_START__';
const END = '__FOUNDEROS_PATH_END__';

/** argv for `$SHELL -l -i -c ...` that prints PATH between two markers. */
export function pathProbeArgs(): string[] {
  return ['-l', '-i', '-c', `printf '%s' "${START}$PATH${END}"`];
}

export function parsePathProbe(stdout: string): string | null {
  const end = stdout.lastIndexOf(END);
  if (end < 0) return null;
  const start = stdout.lastIndexOf(START, end);
  if (start < 0) return null;
  const value = stdout.slice(start + START.length, end).trim();
  return value || null;
}

/** PATH first, then the usual install places; absolute, deduplicated. */
export function candidateDirs(pathValue: string | null | undefined, home: string): string[] {
  const dirs = [
    ...(pathValue ?? '').split(':'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'),
    '/usr/bin',
    '/bin',
  ];
  return [...new Set(dirs.filter((d) => d && path.isAbsolute(d)))];
}

export function findBinary(name: string, dirs: string[], isExecutable: (p: string) => boolean): string | null {
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}
