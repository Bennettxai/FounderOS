/**
 * Local directories: the FounderOS checkout (TERMINAL's REPO quick pick) and
 * the BUILD chat's working directory.
 */
import path from 'node:path';

type Env = Record<string, string | undefined>;
type IsDir = (p: string) => boolean;

export function expandHome(p: string, home: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

/** The default checkout: ~/Projects/FounderOS. */
export function defaultRepoPath(home: string): string {
  return path.join(home, 'Projects', 'FounderOS');
}

function fromEnv(value: string | undefined, home: string, isDir: IsDir): string | null {
  const v = value?.trim();
  if (!v) return null;
  const p = path.resolve(expandHome(v, home));
  return isDir(p) ? p : null;
}

/** FOUNDEROS_REPO when it is a directory, else the default checkout, else null. */
export function resolveRepoPath(env: Env, home: string, isDir: IsDir): string | null {
  const explicit = fromEnv(env.FOUNDEROS_REPO, home, isDir);
  if (explicit) return explicit;
  const d = defaultRepoPath(home);
  return isDir(d) ? d : null;
}

/** FOUNDEROS_CHAT_CWD when it is a directory, else the repo, else home. */
export function resolveChatCwd(env: Env, repoPath: string | null, home: string, isDir: IsDir): string {
  return fromEnv(env.FOUNDEROS_CHAT_CWD, home, isDir) ?? repoPath ?? home;
}

export function cwdFor(choice: 'home' | 'repo', where: { home: string; repoPath: string | null }): string {
  return choice === 'repo' && where.repoPath ? where.repoPath : where.home;
}
