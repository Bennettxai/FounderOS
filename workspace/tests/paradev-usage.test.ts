import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Exec } from '../src/main/exec';
import { createParadevUsage } from '../src/main/paradev-usage';

const host = {
  healthy: true, running: true, pid: 455, endpoint: 'http://127.0.0.1:47000',
  organizationId: '20000000-1111-4000-8000-0123456789ab',
};
const quota = {
  agent: 'claude', plan: 'Max', email: 'person@example.test', isDefault: true, sourceLabel: 'Keychain',
  status: 'ok', windows: [{ label: 'Weekly', usedPercent: 15, resetsAt: null }],
  accountKey: 'secret-key', statusDetail: 'private detail', selection: '/private/path',
};
const series = {
  days: 7, buckets: Array.from({ length: 7 }, (_, i) => ({
    day: '2026-12-0' + (i + 1), agents: { claude: { tokens: 4, usd: 0.25 } },
  })),
  totals: { uncachedInput: 21, cachedInput: 0, cacheWrite: 0, output: 7, cacheSavingsUsd: 0, approximate: true },
  projectDetails: { private: 'never forward' },
};
let home: string, file: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'bos-paradev-usage-')));
  const dir = join(home, '.paradev', 'host', host.organizationId);
  mkdirSync(dir, { recursive: true });
  file = join(dir, 'manifest.json');
  writeFileSync(file, JSON.stringify({ ...host, authToken: 'fixture-local-only' }), { mode: 0o600 });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function setup(data: unknown, status = host) {
  const exec = vi.fn<Exec>(async () => ({
    code: 0, error: null, timedOut: false, overflow: false, stderr: '', stdout: Buffer.from(JSON.stringify(status)),
  }));
  const get = vi.fn<typeof fetch>(async () => Response.json({ result: { data: { json: data } } }));
  return { exec, get, service: createParadevUsage(home, exec, get) };
}

describe('Paradev usage on this Mac', () => {
  test('keeps a validated source timestamp for each quota without inventing one', async () => {
    const time = '2026-12-13T04:01:42.000Z';
    const { service } = setup([{ ...quota, fetchedAt: time }, { ...quota, fetchedAt: 'bad' }, quota]);
    expect((await service.quota())?.map(p => p.capturedAt)).toEqual([time, null, null]);
  });
  test('advertises history after verifying the host even when the quota call times out', async () => {
    const { service, get } = setup(series);
    const verified = vi.fn();
    get.mockRejectedValueOnce(Error('timeout'));
    expect(await service.quota(verified)).toBeNull();
    expect(verified).toHaveBeenCalledOnce();
    expect(await service.history(7)).toMatchObject({ days: 7 });
    writeFileSync(file, '{}');
    await service.quota(verified);
    expect(verified).toHaveBeenCalledOnce();
  });
  test('reads only official fields and distinguishes stale profiles and scoped limits', async () => {
    const { get, exec, service } = setup([quota, {
      ...quota, sourceLabel: '~/.claude-work', isDefault: false, status: 'token_stale',
    }, { ...quota, agent: 'agy', windows: [{ id: '3p-weekly', label: 'Weekly \u2014 Claude and GPT Models', usedPercent: 8, resetsAt: null }] }]);
    const rows = await service.quota();
    expect(rows).toMatchObject([
      { label: 'Claude Code', provider: 'claude', plan: 'Max', account: quota.email, active: true, status: 'ok', windows: quota.windows },
      { label: 'Claude · work', status: 'stale', active: false, windows: [] },
      { label: 'Antigravity', provider: 'antigravity', windows: [{ id: '3p-weekly', label: 'Weekly · Claude and GPT Models' }] },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/private|secret-key|fixture-local-only/);
    expect(exec).toHaveBeenCalledWith(join(home, '.paradev/bin/paradev'), ['status', '--json'], expect.anything());
    expect(get).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/127\.0\.0\.1:47000\/trpc\/usage\.quota\?/), expect.objectContaining({
      method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer fixture-local-only' },
    }));
  });

  test('coalesces a range, strips workspace and session details and validates all totals', async () => {
    const { service, get } = setup(series);
    const [a, b] = await Promise.all([service.history(7), service.history(7)]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a).toEqual({ days: 7, buckets: series.buckets, totals: series.totals });
    expect(decodeURIComponent(String(get.mock.calls[0]?.[0]))).toContain('/trpc/usage.history?input={"json":{"days":7}}');
    expect(await setup(series).service.history(30)).toBeNull();
    expect(await setup({ ...series, totals: { ...series.totals, cachedInput: -4 } }).service.history(7)).toBeNull();
    expect(await setup({ ...series, buckets: Array(7).fill(series.buckets[0]) }).service.history(7)).toBeNull();
  });

  test('reports aggregate models and workspace costs without session, account or path data', async () => {
    const model = { agent: 'claude', model: 'claude-opus', usd: 1.75, tokens: 28, approximate: true };
    const project = { project: 'Marketing', usd: 1.25, tokens: 20 };
    const totals = { ...series.totals, usd: 1.75, tokens: 28 };
    const result = await setup({
      ...series, totals,
      models: [{ ...model, modelProvider: 'private', accountKey: 'private-key' }],
      projects: [{ ...project, group: '/private/file', id: 'private', sessions: [{ label: 'private prompt' }] },
        { ...project, project: 'Team person@example.test', tokens: 8, usd: 0.5 }],
      modelDetails: { sessions: [{ id: 'private', label: 'private prompt' }] },
    }).service.history(7);
    expect(result?.models).toEqual([model]);
    expect(result?.projects).toEqual([project, { project: 'Hidden workspace', usd: 0.5, tokens: 8 }]);
    expect(result?.totals).toEqual(totals);
    expect(JSON.stringify(result)).not.toMatch(/private|example\.test|prompt|Details/);
    expect(await setup({ ...series, totals: { ...totals, usd: -1 } }).service.history(7)).toBeNull();
  });

  test('bounds and cleans optional breakdowns independently of a healthy chart', async () => {
    const project = { project: 'Creative', usd: 1.25, tokens: 20 };
    const model = { agent: 'codex', model: 'gpt-test', usd: 1, tokens: 16, approximate: false };
    const result = await setup({ ...series,
      projects: [null, { ...project, tokens: -1 }, { ...project, project: 'x'.repeat(500) }, project,
        ...['/private/worktree', 'C:\\private\\worktree', 'sk-private-1234567890abcdef', host.organizationId]
          .map(name => ({ ...project, project: name }))],
      models: [model, { ...model, agent: 'secret' }, { ...model, tokens: 1.5 }, { ...model, usd: -0.1 },
        { ...model, model: 'x'.repeat(500) }, { ...model, model: 'private@host.test' }],
    }).service.history(7);
    expect(result?.projects?.[0]).toEqual(project);
    expect(result?.models?.[0]).toEqual(model);
    expect(result?.models).toHaveLength(2);
    expect(result?.projects).toHaveLength(5);
    expect(JSON.stringify(result)).not.toMatch(/private|secret|20000000-1111|xxxx/);
    const many = await setup({ ...series, models: Array(500).fill(model), projects: Array(1500).fill(project) }).service.history(7);
    expect(many?.models).toHaveLength(128);
    expect(many?.projects).toHaveLength(1000);
    const partial = await setup({ ...series, projects: {}, models: 'bad' }).service.history(7);
    expect(partial?.buckets).toEqual(series.buckets);
    expect(partial?.models).toEqual([]);
    expect(partial?.projects).toEqual([]);
  });

  test('no credential ever goes to a different endpoint or a stale host', async () => {
    for (const overrides of [{ endpoint: 'https://outside.test' }, { pid: 7123 }, { healthy: false },
      { endpoint: host.endpoint + '@bad.example' }, { organizationId: '..' }]) {
      const { get, service } = setup([quota], { ...host, ...overrides });
      expect(await service.quota()).toBeNull();
      expect(get).not.toHaveBeenCalled();
    }
    chmodSync(file, 0o644);
    const { get, service } = setup([quota]);
    expect(await service.quota()).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });
  test('rejects out-of-range windows without losing a healthy sibling or passing internal identifiers to the UI', async () => {
    const broken = { ...quota, windows: [{ label: 'Weekly', usedPercent: 122, resetsAt: null }] };
    const { service } = setup([broken, quota]);
    expect((await service.quota())?.map(p => p.status)).toEqual(['ok']);
    const large = setup([{ ...quota, extra: 'x'.repeat(256 * 1024) }]);
    expect(await large.service.quota()).toBeNull();
  });
});
