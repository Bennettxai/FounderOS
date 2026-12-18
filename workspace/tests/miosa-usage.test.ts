import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Exec } from '../src/main/exec';
import { createMachines } from '../src/main/machines/service';
import { MiosaUsageResultSchema } from '../src/shared/machines';

const tenant = '00000000-0000-0000-0000-000000000001';
const user = '00000000-0000-0000-0000-000000000002';
const start = '2026-12-01T00:00:00Z';
const end = '2026-12-31T23:59:59Z';
const plan = { data: {
  plan: { name: 'Pro', price_cents: 1299 }, limits: { api_rate_limit_rpm: 1000, max_sandboxes: 50 },
  usage: { credits_balance: 60.25, credits_used_this_month: 12, computers_active: 2, sandboxes_active: 0 },
} };
const row = { day: '2026-12-31T00:00:00.000000Z', input_tokens: 10, output_tokens: 4, credits_spent: 1.5, model: 'private' };
const daily = { from: start, to: end, usage: [{ ...row, day: start }, row, { ...row, input_tokens: 7, credits_spent: 1 }], total_credits: 12 };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(end)); });
afterEach(() => { vi.useRealTimers(); });

function fixture(options: { plan?: unknown; daily?: unknown; tenant?: string; switchUser?: boolean } = {}) {
  let reads = 0;
  const exec = vi.fn<Exec>(async (_, args) => {
    const value = args[0] === 'whoami' ? { data: {
      id: options.tenant ?? tenant, user: { id: options.switchUser && reads++ ? tenant : user, email: 'private' },
    } } : args[0] === 'device' ? { data: [] }
      : args[0] === 'billing' ? ('plan' in options ? options.plan : plan)
      : args[0] === 'api' ? ('daily' in options ? options.daily : daily) : null;
    return { code: value === null ? 1 : 0, stdout: Buffer.from(JSON.stringify(value)),
      stderr: 'private failure detail', timedOut: false, overflow: false, error: null };
  });
  const service = createMachines({
    exec, home: '/home/test', pathValue: async () => '/bin', isExecutable: path => path === '/bin/miosa', open: async () => {},
  });
  return { service, exec };
}

test('pins month-to-date billing to the signed-in account and sums model rows separately from the credit balance', async () => {
  const { service, exec } = fixture();
  const devices = await service.list();
  exec.mockClear();
  const result = await service.usage();
  expect(result).toEqual({
    ok: true, account: devices.ok && devices.account, plan: 'Pro', month: '2026-12', fetchedAt: new Date(end).toISOString(),
    balanceCredits: 60.25, monthCredits: 12, tokensIn: 27, tokensOut: 12, aiCredits: 4,
    tokenLimit: null, activeVMs: 2, activeSandboxes: 0,
  });
  expect(MiosaUsageResultSchema.parse(result)).toEqual(result);
  const flags = ['--json', '--org', tenant, '--retries', '0'];
  const whoami = ['whoami', '--json', '--retries', '0'];
  expect(exec.mock.calls.map(([, args]) => args)).toEqual([
    whoami, ['billing', 'plan', ...flags], ['api', 'GET', '/credits/usage?from=' + start + '&to=' + end, ...flags], whoami,
  ]);
  expect(JSON.stringify(result)).not.toMatch(/private|00000000-/);
});

test('preserves plan details when model usage is unavailable, incomplete or for a rolling period', async () => {
  for (const bad of [null, {}, { ...daily, usage: null }, { ...daily, from: '2026-12-02T00:00:00Z' },
    { ...daily, to: '2026-12-30T23:59:59Z' }, { ...daily, usage: [{ ...row, day: '2026-11-25T00:00:00Z' }] }]) {
    expect(await fixture({ daily: bad }).service.usage()).toMatchObject({
      ok: true, balanceCredits: 60.25, monthCredits: 12, tokensIn: null, tokensOut: null, aiCredits: null, tokenLimit: null,
    });
  }
});

test('zero model usage stays zero while missing plan details remain unknown', async () => {
  const result = await fixture({ plan: null, daily: { ...daily, usage: [] } }).service.usage();
  expect(result).toMatchObject({ ok: true, plan: 'MIOSA', balanceCredits: null, monthCredits: null, tokensIn: 0,
    tokensOut: 0, aiCredits: 0, activeVMs: null, activeSandboxes: null, tokenLimit: null });
});

test('accepts equivalent UTC precision and discards readings that span a month change', async () => {
  const { service } = fixture({ daily: { ...daily, from: new Date(start).toISOString(), to: new Date(end).toISOString() } });
  expect(await service.usage()).toMatchObject({ tokensIn: 27, tokensOut: 12 });
  const crossing = fixture();
  const run = crossing.exec.getMockImplementation()!;
  crossing.exec.mockImplementation(async (...args) => {
    if (args[1][0] === 'billing') vi.setSystemTime(new Date('2027-01-01T00:00:01Z'));
    return run(...args);
  });
  expect((await crossing.service.usage()).ok).toBe(false);
});

test('invalid or overflowing tokens invalidate that total, not other valid readings', async () => {
  const result = await fixture({
    plan: { data: { ...plan.data, plan: { name: 'private@example.com' }, usage: { credits_balance: 0, computers_active: -1 } } },
    daily: { ...daily, usage: [row, { ...row, input_tokens: Number.MAX_SAFE_INTEGER, credits_spent: 'missing' }] },
  }).service.usage();
  expect(result).toMatchObject({ ok: true, plan: 'MIOSA', tokensIn: null, tokensOut: 8, aiCredits: null,
    activeVMs: null, balanceCredits: 0, monthCredits: null });
});

test('rejects malformed identities before billing and discards results after an account switch or total outage', async () => {
  const invalid = fixture({ tenant: '--invalid' });
  expect(await invalid.service.usage()).toMatchObject({ ok: false });
  expect(invalid.exec).toHaveBeenCalledTimes(1);
  for (const options of [{ switchUser: true }, { plan: null, daily: null }, { plan: { data: { usage: {} } }, daily: {} }]) {
    const result = await fixture(options).service.usage();
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/private|00000000-/);
  }
});

test('only the whitelisted, validated aggregate fields can cross IPC', async () => {
  const result = await fixture().service.usage();
  for (const invalid of [
    { account: user }, { month: '2026-13' }, { fetchedAt: 'now' }, { plan: 'private@example.com' },
    { balanceCredits: '12' }, { tokensOut: 1.5 }, { activeVMs: -1 }, { aiCredits: -1 }, { email: 'private' },
  ]) expect(MiosaUsageResultSchema.safeParse({ ...result, ...invalid }).success).toBe(false);
});
