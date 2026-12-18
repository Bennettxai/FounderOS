import { z } from 'zod';
import { usageLabel } from '../../shared/usage-label';
import { miosaOwner, orgArgs } from './miosa';
import type { MachineRun } from './types';

const count = z.int().nonnegative().nullable().catch(null);
const credits = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().catch(null);
const plan = z.object({
  plan: z.object({ name: z.string().max(64) }).catch({ name: 'MIOSA' }),
  usage: z.object({
    credits_balance: z.number().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).nullable().catch(null),
    credits_used_this_month: credits, computers_active: count, sandboxes_active: count,
  }),
});
const daily = z.object({
  from: z.iso.datetime(), to: z.iso.datetime(),
  usage: z.array(z.object({
    day: z.iso.datetime(), input_tokens: count, output_tokens: count, credits_spent: credits,
  })).max(16384),
});

export async function readMiosaUsage(run: MachineRun) {
  const { scope } = await miosaOwner(run);
  const fetchedAt = new Date().toISOString();
  const month = fetchedAt.slice(0, 7);
  // The billing usage subcommand defaults to a rolling 30 days, even on the 31st.
  const from = month + '-01T00:00:00Z';
  const to = fetchedAt.slice(0, 19) + 'Z';
  const read = (...args: string[]) => run('miosa', [...args, '--json', ...orgArgs(scope)]).then(JSON.parse).catch(() => null);
  const [billing, activity] = await Promise.all([
    read('billing', 'plan'), read('api', 'GET', '/credits/usage?from=' + from + '&to=' + to),
  ]);
  // Billing replies have no user identifier. Do not mix results across profile changes.
  if ((await miosaOwner(run)).scope !== scope || !new Date().toISOString().startsWith(month)) {
    throw new Error('Account or billing month changed.');
  }
  const current = plan.safeParse(billing?.data).data;
  const data = daily.safeParse(activity).data;
  const end = Date.parse(to);
  const rows = data && Date.parse(data.from) === Date.parse(from) && Date.parse(data.to) === end &&
    data.usage.every(row => row.day.startsWith(month + '-') && Date.parse(row.day) <= end) ? data.usage : null;
  function sum(key: 'input_tokens' | 'output_tokens' | 'credits_spent') {
    if (!rows) return null;
    let total = 0;
    for (const row of rows) {
      const value = row[key];
      if (value === null) return null;
      total += value;
    }
    return total <= Number.MAX_SAFE_INTEGER ? total : null;
  }
  const metrics = {
    balanceCredits: current?.usage.credits_balance ?? null,
    monthCredits: current?.usage.credits_used_this_month ?? null,
    activeVMs: current?.usage.computers_active ?? null, activeSandboxes: current?.usage.sandboxes_active ?? null,
    tokensIn: sum('input_tokens'), tokensOut: sum('output_tokens'), aiCredits: sum('credits_spent'),
    // MIOSA reports a credit balance, not a fixed token allowance.
    tokenLimit: null,
  };
  if (Object.values(metrics).every(value => value === null)) throw new Error('No usage data.');
  return { ...metrics, scope, month, fetchedAt, plan: usageLabel(current?.plan.name ?? '', '') || 'MIOSA' };
}
