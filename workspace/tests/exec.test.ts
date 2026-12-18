import { describe, expect, test } from 'vitest';
import { createExec, type ExecOptions } from '../src/main/exec';

const exec = createExec();
const NODE = process.execPath;
const opts = (over: Partial<ExecOptions> = {}): ExecOptions => ({
  cwd: process.cwd(),
  env: { PATH: process.env.PATH ?? '' },
  timeoutMs: 10_000,
  maxBytes: 1_000_000,
  ...over,
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('exec: one short command, no shell, never rejects', () => {
  test('returns stdout as bytes, with the exit code', async () => {
    const r = await exec(NODE, ['-e', "process.stdout.write('a\\0b')"], opts());
    expect(r).toMatchObject({ code: 0, timedOut: false, overflow: false, error: null, stderr: '' });
    expect([...r.stdout]).toEqual([97, 0, 98]);
  });

  test('a failing command is a result, not a throw: its code and what it said', async () => {
    const r = await exec(NODE, ['-e', "console.error('bad ref'); process.exit(3)"], opts());
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('bad ref');
    expect(r.error).toBeNull();
  });

  test('a program that is not there says so', async () => {
    const r = await exec('/nowhere/at/all/paradev', ['ws', 'list'], opts());
    expect(r.code).toBeNull();
    expect(r.error).toMatch(/ENOENT/);
    expect(r.stdout).toHaveLength(0);
  });

  test('arguments are passed as they are: nothing is read by a shell', async () => {
    const odd = '$(echo hi); `id` && rm -rf ~ "quoted" \'single\' *';
    const r = await exec(NODE, ['-e', 'process.stdout.write(process.argv[1])', odd], opts());
    expect(r.stdout.toString('utf8')).toBe(odd);
  });

  test('the environment is exactly the one given', async () => {
    const r = await exec(
      NODE,
      ['-e', 'process.stdout.write(String(process.env.ONLY_THIS) + "/" + String(process.env.HOME))'],
      opts({ env: { ONLY_THIS: 'yes' } }),
    );
    expect(r.stdout.toString('utf8')).toBe('yes/undefined');
  });

  test('input goes to stdin', async () => {
    const r = await exec(NODE, ['-e', 'process.stdin.pipe(process.stdout)'], opts({ input: 'one\0two\0' }));
    expect(r.stdout.toString('utf8')).toBe('one\0two\0');
    expect(r.code).toBe(0);
  });

  test('a command that hangs is killed at the timeout, along with what it started', async () => {
    const script =
      "const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });" +
      'process.stdout.write(String(c.pid)); setTimeout(() => {}, 60000);';
    const started = Date.now();
    const r = await exec(NODE, ['-e', script], opts({ timeoutMs: 400 }));
    expect(r.timedOut).toBe(true);
    expect(r.code).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
    const grandchild = Number(r.stdout.toString('utf8'));
    expect(grandchild).toBeGreaterThan(1);
    await new Promise((res) => setTimeout(res, 150));
    expect(alive(grandchild)).toBe(false);
  });

  test('output past the cap stops the command and keeps the first bytes', async () => {
    const r = await exec('/usr/bin/yes', ['line'], opts({ maxBytes: 10_000 }));
    expect(r.overflow).toBe(true);
    expect(r.stdout).toHaveLength(10_000);
    expect(r.stdout.subarray(0, 10).toString('utf8')).toBe('line\nline\n');
  });
});
