import { activeLogins, type LocalHistory, type UsageHistory, type UsagePlan, type UsageRange, type UsageWindow } from '../../shared/usage';

export function countdown(end: string | null, now: number): string | null {
  if (!end) return null;
  const minutes = Math.ceil((Date.parse(end) - now) / 60_000);
  if (!(minutes > 0)) return null;
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + 'd ' + (hours % 24) + 'h';
  return (hours ? hours + 'h ' : '') + (minutes % 60) + 'm';
}

export function liveWindows(plan: UsagePlan, now: number) {
  return plan.status === 'ok' ? plan.windows.filter(w => !w.resetsAt || countdown(w.resetsAt, now)) : [];
}

/** One ring per provider. The pop-up still lists every window on every account. */
export function planRings(plans: UsagePlan[], now: number) {
  const rings = new Map<string, { plan: UsagePlan; window: UsageWindow }>();
  const loggedIn = new Set(activeLogins(plans));
  const current = new Set([...loggedIn].map(p => p.provider));
  const defaults = new Set(plans.filter(p => p.active).map(p => p.provider));
  for (const plan of plans) {
    const eligible = current.has(plan.provider) ? loggedIn.has(plan) : plan.active || !defaults.has(plan.provider);
    if (!eligible && plan.source !== 'device') continue;
    for (const window of liveWindows(plan, now)) {
      const old = rings.get(plan.provider);
      if (!old || window.usedPercent > old.window.usedPercent) {
        rings.set(plan.provider, { plan, window });
      }
    }
  }
  return [...rings.values()];
}

/** The panel unmounts between views. Refresh gives the report a new timestamp. */
export function historyByReport(read: (days: UsageRange) => Promise<LocalHistory | null>) {
  const cache = new Map<UsageRange, { fetchedAt: string; result: Promise<LocalHistory | null> }>();
  return (days: UsageRange, fetchedAt: string) => {
    const hit = cache.get(days);
    if (hit?.fetchedAt === fetchedAt) return hit.result;
    const result = read(days).catch(() => null);
    cache.set(days, { fetchedAt, result });
    return result;
  };
}

export function localDay(buckets: LocalHistory['buckets'], day: string | null) {
  const bucket = buckets.find(b => b.day === day);
  if (!bucket) return;
  let tokens = 0, usd = 0;
  for (const entry of Object.values(bucket.agents)) {
    tokens += entry.tokens;
    usd += entry.usd;
  }
  return { ...bucket, tokens, usd };
}

export function chartTicks(max: number, cost: boolean) {
  const target = Math.max(max / 3, cost ? 0.01 : 1);
  const scale = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].map(n => n * scale).find(n => n >= target && (cost || Number.isInteger(n)))!;
  return [3 * step, 2 * step, step, 0];
}

/** A cubic per day, with flat tangents at peaks so the curve never invents a higher reading. */
export function chartCurve(values: number[], ceiling: number) {
  const y = values.map(v => 100 * (1 - v / ceiling));
  const slopes = y.map((value, i) => {
    const a = value - (y[i - 1] ?? value), b = (y[i + 1] ?? value) - value;
    return a * b > 0 ? 2 * a * b / (a + b) : 0;
  });
  let path = 'M0.5,' + y[0];
  for (let i = 1; i < y.length; i++) {
    path += ' C' + (i - 1 / 6) + ',' + (y[i - 1]! + slopes[i - 1]! / 3) +
      ' ' + (i + 1 / 6) + ',' + (y[i]! - slopes[i]! / 3) + ' ' + (i + 0.5) + ',' + y[i];
  }
  return path;
}

export function localTotals(buckets: LocalHistory['buckets'], metric: 'tokens' | 'usd') {
  const ids = new Set(buckets.flatMap(b => Object.keys(b.agents)));
  const providers = [...ids].map(provider => ({
    provider, processed: buckets.reduce((sum, b) => sum + (b.agents[provider]?.[metric] ?? 0), 0),
  })).sort((a, b) => b.processed - a.processed);
  const days = buckets.map(b => ({
    day: b.day, values: providers.map(p => b.agents[p.provider]?.[metric] ?? 0),
  }));
  return { providers, days, processed: providers.reduce((sum, p) => sum + p.processed, 0) };
}

export function tokenTotals(history: UsageHistory[]) {
  let input = 0, cached = 0, written = 0, output = 0;
  let cost: number | null = 0;
  const byDate = new Map<string, (number | null)[]>();
  const providers = history.map(({ provider, days }, index) => {
    let processed = 0;
    for (const day of days) {
      // Codex includes cache hits in input_tokens. Claude reports them separately.
      const fresh = provider === 'codex' ? Math.max(0, day.in - day.cacheRead) : day.in;
      const total = fresh + day.out + day.cacheRead + day.cacheWrite;
      input += fresh;
      cached += day.cacheRead;
      written += day.cacheWrite;
      output += day.out;
      processed += total;
      if (day.costUsd === null) cost = null;
      else if (cost !== null) cost += day.costUsd;
      const values = byDate.get(day.day) ?? Array<number | null>(history.length).fill(null);
      values[index] = total;
      byDate.set(day.day, values);
    }
    return { provider, processed };
  });
  const days = [...byDate.keys()].sort().map(day => ({ day, values: byDate.get(day)! }));
  return { processed: input + output + cached + written, input, output, cached, written, providers, days, cost: days.length ? cost : null };
}
