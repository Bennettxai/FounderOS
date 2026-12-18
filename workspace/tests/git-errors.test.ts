import { describe, expect, test } from 'vitest';
import type { Exec, ExecResult } from '../src/main/exec';
import { gitChanges } from '../src/main/git/changes';
import { gitDiff } from '../src/main/git/diff';
import { createGit } from '../src/main/git/run';
import { gitSummary } from '../src/main/git/summary';

/** git that answers from a script: the first matching rule wins. */
function scripted(rules: [RegExp, Partial<ExecResult> & { out?: string }][]) {
  const seen: string[] = [];
  const exec: Exec = async (_file, args) => {
    const line = args.join(' ');
    seen.push(line);
    const rule = rules.find(([re]) => re.test(line));
    const over = rule?.[1] ?? {};
    return { code: 0, stdout: Buffer.from(over.out ?? ''), stderr: '', timedOut: false, overflow: false, error: null, ...over };
  };
  return { seen, git: createGit({ exec, binary: 'git', env: {}, cwd: '/w/root' }) };
}

const ROOT = '/w/root';
const TOP: [RegExp, { out: string }] = [/rev-parse --show-toplevel/, { out: `${ROOT}\n` }];

describe('git that does not answer is an error with the reason, never a guess', () => {
  test('git is not installed', async () => {
    const { git } = scripted([[/./, { code: null, error: 'spawn git ENOENT' }]]);
    const r = await gitSummary(git, ROOT);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/could not start.*ENOENT/);
  });

  test('git hangs', async () => {
    const { git } = scripted([[/./, { code: null, timedOut: true }]]);
    for (const r of [await gitSummary(git, ROOT), await gitChanges(git, ROOT, 'all')]) {
      expect(r).toMatchObject({ ok: false });
      if (!r.ok) expect(r.error).toMatch(/did not answer in time/);
    }
  });

  test('a repository git refuses to open is an error, not "not a repository"', async () => {
    const { git } = scripted([
      [/rev-parse --show-toplevel/, { code: 128, stderr: "fatal: detected dubious ownership in repository at '/w/root'\n" }],
    ]);
    const r = await gitSummary(git, ROOT);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/dubious ownership/);
  });

  test('a later command timing out fails the whole answer', async () => {
    const { git } = scripted([TOP, [/for-each-ref/, { code: null, timedOut: true }]]);
    expect(await gitSummary(git, ROOT)).toMatchObject({ ok: false });
  });

  test('a diff that fails says what git said', async () => {
    const { git } = scripted([
      TOP,
      [/symbolic-ref/, { out: 'main\n' }],
      [/rev-parse --verify/, { out: 'abc123\n' }],
      [/diff --raw --numstat/, { code: 128, stderr: 'fatal: bad object abc123\n' }],
    ]);
    const r = await gitChanges(git, ROOT, 'uncommitted');
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/bad object/);
  });

  test('more changes than this app reads is an error, not a cut-off list passed off as whole', async () => {
    const { git } = scripted([
      TOP,
      [/symbolic-ref/, { out: 'main\n' }],
      [/rev-parse --verify/, { out: 'abc123\n' }],
      [/diff --raw --numstat/, { code: null, overflow: true }],
    ]);
    const r = await gitChanges(git, ROOT, 'uncommitted');
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/more than this app reads/);
  });
});

describe('what gets asked of git', () => {
  test('a diff request that fails containment never reaches git', async () => {
    const { git, seen } = scripted([TOP]);
    expect(await gitDiff(git, ROOT, '../etc/passwd', 'all')).toMatchObject({ ok: false });
    expect(await gitDiff(git, ROOT, '/etc/passwd', 'all')).toMatchObject({ ok: false });
    expect(seen).toEqual([]);
  });

  test('every diff carries the flags that keep external programs out', async () => {
    const { git, seen } = scripted([TOP, [/symbolic-ref/, { out: 'main\n' }], [/rev-parse --verify/, { out: 'abc123\n' }]]);
    await gitChanges(git, ROOT, 'uncommitted');
    const diffs = seen.filter((l) => / diff /.test(` ${l} `));
    // One run of git gives both the statuses and the line counts.
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toContain('--raw --numstat -z');
    for (const line of diffs) {
      expect(line).toContain('--no-ext-diff');
      expect(line).toContain('--no-textconv');
      expect(line).toContain(' abc123 --');
    }
  });
});
