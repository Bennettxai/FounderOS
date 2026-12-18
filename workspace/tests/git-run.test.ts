import { describe, expect, test } from 'vitest';
import type { Exec, ExecOptions } from '../src/main/exec';
import { createGit, GIT_READ_COMMANDS, gitEnv } from '../src/main/git/run';

type Call = { file: string; args: string[]; opts: ExecOptions };

function recorder() {
  const calls: Call[] = [];
  const exec: Exec = async (file, args, opts) => {
    calls.push({ file, args: [...args], opts });
    return { code: 0, stdout: Buffer.from('ok'), stderr: '', timedOut: false, overflow: false, error: null };
  };
  return { calls, exec };
}

const BASE_ENV = { PATH: '/usr/bin', HOME: '/Users/b' };

describe('gitEnv: what every git this app runs sees', () => {
  const env = gitEnv({
    ...BASE_ENV,
    GIT_DIR: '/somewhere/else/.git',
    GIT_WORK_TREE: '/somewhere/else',
    GIT_INDEX_FILE: '/tmp/index',
    GIT_EXTERNAL_DIFF: '/tmp/evil',
    GIT_SSH_COMMAND: 'x',
  });

  test('takes no optional locks, so it never writes the index behind an agent working there', () => {
    expect(env.GIT_OPTIONAL_LOCKS).toBe('0');
  });

  test('never asks for a password, and reads a file name as a name, not a pattern', () => {
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_LITERAL_PATHSPECS).toBe('1');
  });

  test('drops any git settings inherited from whoever launched the app', () => {
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_WORK_TREE).toBeUndefined();
    expect(env.GIT_INDEX_FILE).toBeUndefined();
    expect(env.GIT_EXTERNAL_DIFF).toBeUndefined();
    expect(env.GIT_SSH_COMMAND).toBeUndefined();
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/Users/b');
  });
});

describe('createGit: read-only git in one folder', () => {
  test('runs the given binary in the root, hooks and the fsmonitor switched off, no pager', async () => {
    const { calls, exec } = recorder();
    const git = createGit({ exec, binary: '/usr/bin/git', env: BASE_ENV, cwd: '/w/root' });
    await git(['rev-parse', '--show-toplevel']);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.file).toBe('/usr/bin/git');
    expect(call.opts.cwd).toBe('/w/root');
    expect(call.args.slice(-2)).toEqual(['rev-parse', '--show-toplevel']);
    const flags = call.args.slice(0, -2).join(' ');
    expect(flags).toContain('-c core.hooksPath=/dev/null');
    expect(flags).toContain('-c core.fsmonitor=false');
    expect(flags).toContain('-c core.quotepath=false');
    expect(flags).toContain('--no-pager');
    expect(call.opts.env.GIT_OPTIONAL_LOCKS).toBe('0');
  });

  test('has a timeout and an output cap by default, and takes others per call', async () => {
    const { calls, exec } = recorder();
    const git = createGit({ exec, binary: 'git', env: BASE_ENV, cwd: '/w/root' });
    await git(['diff', '--name-status', '-z', 'HEAD']);
    await git(['cat-file', 'blob', 'HEAD:a.txt'], { timeoutMs: 1234, maxBytes: 99, input: 'x' });
    expect(calls[0]!.opts.timeoutMs).toBe(8000);
    expect(calls[0]!.opts.maxBytes).toBeGreaterThan(1_000_000);
    expect(calls[1]!.opts).toMatchObject({ timeoutMs: 1234, maxBytes: 99, input: 'x' });
  });

  test('the commands it may run all read', () => {
    expect([...GIT_READ_COMMANDS].sort()).toEqual(
      ['cat-file', 'check-ignore', 'config', 'diff', 'for-each-ref', 'ls-files', 'merge-base', 'rev-parse', 'symbolic-ref', 'worktree'].sort(),
    );
  });

  test('anything that writes, runs a hook or talks to a remote is refused before it starts', async () => {
    const { calls, exec } = recorder();
    const git = createGit({ exec, binary: 'git', env: BASE_ENV, cwd: '/w/root' });
    const refused = [
      ['commit', '-m', 'x'],
      ['add', '-A'],
      ['checkout', 'main'],
      ['switch', 'main'],
      ['reset', '--hard'],
      ['clean', '-fd'],
      ['stash'],
      ['push'],
      ['pull'],
      ['fetch'],
      ['merge', 'main'],
      ['rebase', 'main'],
      ['status'],
      ['gc'],
      ['config', 'user.name', 'x'],
      ['config', '--global', '--get', 'remote.origin.url'],
      ['config', '--local', '--get', 'credential.helper'],
      ['config', '--local', '--get', 'remote.origin.url', '--list'],
      ['config', '--local --get remote.origin.url'],
      ['update-ref', 'refs/heads/x', 'HEAD'],
      ['worktree', 'add', '../x'],
      ['worktree', 'remove', '../x'],
      ['worktree', 'prune'],
      ['worktree'],
      ['diff', '--output=/tmp/x', 'HEAD'],
      ['diff', '--output', '/tmp/x', 'HEAD'],
      ['symbolic-ref', 'HEAD', 'refs/heads/other'],
      ['symbolic-ref', '-d', 'HEAD'],
      [],
    ];
    for (const args of refused) {
      await expect(git(args), args.join(' ')).rejects.toThrow(/read-only/);
    }
    expect(calls).toEqual([]);
  });

  test('check-ignore refuses literal pathspecs, so it alone runs without that setting', async () => {
    const { calls, exec } = recorder();
    const git = createGit({ exec, binary: 'git', env: BASE_ENV, cwd: '/w/root' });
    await git(['check-ignore', '-z', '--stdin'], { input: 'a\0' });
    await git(['diff', '--numstat', '-z', 'HEAD']);
    expect(calls[0]!.opts.env.GIT_LITERAL_PATHSPECS).toBeUndefined();
    expect(calls[0]!.opts.env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(calls[1]!.opts.env.GIT_LITERAL_PATHSPECS).toBe('1');
  });

  test('the reads it needs go through', async () => {
    const { calls, exec } = recorder();
    const git = createGit({ exec, binary: 'git', env: BASE_ENV, cwd: '/w/root' });
    await git(['worktree', 'list', '--porcelain', '-z']);
    await git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
    await git(['diff', '--no-index', '--', '/dev/null', 'new file.txt']);
    await git(['ls-files', '--others', '--exclude-standard', '-z']);
    await git(['config', '--local', '--get', 'remote.origin.url']);
    expect(calls).toHaveLength(5);
  });
});
