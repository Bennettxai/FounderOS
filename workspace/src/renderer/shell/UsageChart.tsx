import { ArrowRight, Cpu } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import type { LocalHistory, UsageHistory, UsageRange } from '../../shared/usage';
import { founderos } from '../api';
import antigravity from '../assets/antigravity.svg';
import { PresetIcon } from '../terminal/PresetIcon';
import { chartCurve, chartTicks, historyByReport, localDay, localTotals, tokenTotals } from './plan-usage';

const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const calendar = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dateLabel = (day: string) => calendar.format(Date.parse(day));
export const PROVIDERS: Record<string, string> = {
  claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', agy: 'Antigravity', ollama: 'Ollama',
  grok: 'Grok', opencode: 'OpenCode', cursor: 'Cursor', copilot: 'Copilot', pi: 'Pi', omp: 'Oh My Pi', muse: 'Muse Code', devin: 'Devin',
};
export const COLORS: Record<string, string> = {
  claude: '#d97350', codex: '#259fde', antigravity: 'var(--dashboard-blue)', agy: 'var(--dashboard-blue)', ollama: '#b4a4fb',
  grok: '#5f86c9', opencode: '#e8bf67', cursor: '#a082df', copilot: '#22a5b8', pi: '#d86c9e', omp: 'var(--dashboard-reply)',
  fx: '#7888ef', muse: '#ea8ca8', devin: '#a986cd', hermes: '#c4984e',
};

export function ProviderIcon({ id }: { id: string }) {
  if (id === 'claude' || id === 'codex') return <PresetIcon id={id} className="size-4 shrink-0" />;
  if (id === 'antigravity' || id === 'agy') return <img src={antigravity} alt="" className="size-4 shrink-0" />;
  return <Cpu className="size-4 shrink-0" aria-hidden style={{ color: COLORS[id] }} />;
}

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const preciseUsd = (value: number) => value > 0 && value < 0.01 ? '<$0.01' : money.format(value);
const usd = (value: number) => value >= 100 ? dollars.format(value) : preciseUsd(value);
const share = (value: number, total: number) => total > 0 ? Math.round(100 * value / total) + '%' : 'N/A';
const choice = (active: boolean) => cn('glass-row glass-transition h-7 rounded-input px-2.5 text-cap text-g-muted hover:glass-row-hover focus-visible:glass-focus',
  active && 'glass-convex glass-current text-g-ink');
const colorFor = (id: string) => COLORS[id] ?? 'var(--dashboard-blue)';

function Breakdowns({ local, totalUsd, tokens }: { local: LocalHistory; totalUsd: number; tokens: number }) {
  const [expanded, expand] = useState(false);
  const [allModels, showModels] = useState(false);
  const { models = [], projects = [], totals } = local;
  const peak = Math.max(0, ...projects.map(row => row.usd));
  const more = 'inline-flex items-center gap-1 rounded px-1 text-faint hover:text-g-ink focus-visible:glass-focus';
  return (
    <div className="mt-3 grid gap-5 text-[11px] tabular-nums @min-[680px]:grid-cols-2">
      <div className="min-w-0">
        {models.length ? <table className="w-full table-fixed whitespace-nowrap text-end" aria-label="Model usage at API rates" data-usage-models>
          <thead className="border-b border-g-line text-g-muted">
            <tr className="h-7">
              <th scope="col" className="text-start font-medium">Model
                {models.length > 6 && <button type="button" className={cn(more, 'ms-2')} aria-expanded={allModels}
                  onClick={() => showModels(!allModels)}>{allModels ? 'Show less' : 'All ' + models.length}</button>}
              </th>
              <th scope="col" className="w-[23%] text-end font-medium">Cost</th>
              <th scope="col" className="w-[14%] text-end font-medium">Share</th>
              <th scope="col" className="w-[17%] text-end font-medium">Tokens</th>
            </tr>
          </thead>
          <tbody>
            {models.slice(0, allModels ? models.length : 6).map((row, i) => (
              <tr key={i} className="h-7" data-usage-model={i}>
                <th scope="row" className="text-start font-normal">
                  <div className="flex items-center gap-1.5">
                    <span className="size-1.5 shrink-0 rounded-[2px]" style={{ background: colorFor(row.agent) }} />
                    <span className="truncate" title={row.model}>{row.model}</span>
                  </div>
                </th>
                <td title={row.approximate ? 'Estimated with a fallback rate' : undefined}>{row.approximate && '~'}{usd(row.usd)}</td>
                <td className="text-g-muted">{share(row.usd, totalUsd)}</td>
                <td className="text-g-muted" title={row.tokens.toLocaleString()}>{compactNumber.format(row.tokens)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-g-line font-medium">
            <tr className="h-7">
              <th scope="row" className="text-start font-medium">Total</th>
              <td>{totals.approximate && '~'}{usd(totalUsd)}</td>
              <td className="text-g-muted">{share(totalUsd, totalUsd)}</td>
              <td className="text-g-muted">{compactNumber.format(tokens)}</td>
            </tr>
          </tfoot>
        </table> : <p className="text-g-muted">No model breakdown available</p>}
      </div>
      {projects.length ? <section className="min-w-0" data-usage-workspaces aria-label="Workspace usage at API rates">
        <div className="flex h-7 items-center gap-2 border-b border-g-line font-medium text-g-muted">
          <span className="me-auto">Workspace</span>
          {projects.length > 7 && <button type="button" className={more} data-usage-workspaces-toggle aria-expanded={expanded}
            onClick={() => expand(!expanded)}>
            {expanded ? 'Show less' : 'All ' + projects.length}<ArrowRight aria-hidden className={cn('size-3', expanded && '-rotate-90')} />
          </button>}
          <span>Cost</span>
        </div>
        <ol>
          {projects.slice(0, expanded ? projects.length : 7).map((row, i) => (
            <li key={i} className="flex h-7 flex-col justify-end gap-0.5" data-usage-workspace={i}>
              <div className="flex items-baseline gap-2">
                <span className="me-auto truncate" title={row.project}>{row.project}</span>
                <span className="text-g-muted" title={row.tokens.toLocaleString() + ' tokens'}>{compactNumber.format(row.tokens)}</span>
                <span>{usd(row.usd)}</span>
              </div>
              <div className="h-0.5 overflow-hidden rounded-full bg-g-line">
                <div className="h-full rounded-full bg-[var(--dashboard-blue)]/60" style={{ width: (peak > 0 ? 100 * row.usd / peak : 0) + '%' }} />
              </div>
            </li>
          ))}
        </ol>
      </section> : <p className="text-g-muted">No workspace breakdown available</p>}
    </div>
  );
}

type ChartProps = { history: UsageHistory[]; local?: LocalHistory; cost?: boolean };

export function TokenActivity({ history, local, cost: requestedCost = false }: ChartProps) {
  const cost = !!local && requestedCost;
  const [activeDay, selectDay] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const all = local ? localTotals(local.buckets, cost ? 'usd' : 'tokens') : tokenTotals(history);
  const { days, providers } = all;
  if (!days.length) return <p className="text-body text-g-muted">Token history unavailable</p>;
  if (!providers.length) return <p className="text-body text-g-muted">No recorded usage in this range.</p>;
  const selected = days.find(d => d.day === activeDay);
  const selectedLocal = local && localDay(local.buckets, activeDay);
  const selectedRemote = !local && selected && tokenTotals(history.map(h => ({ ...h, days: h.days.filter(d => d.day === activeDay) })));
  const stats = local ? local.totals : (() => {
    const t = selectedRemote || tokenTotals(history);
    return { cachedInput: t.cached, uncachedInput: t.input, cacheWrite: t.written, output: t.output };
  })();
  const inputs = stats.cachedInput + stats.uncachedInput + stats.cacheWrite;
  const tokens = local?.totals.tokens ?? inputs + stats.output;
  const totalUsd = local?.totals.usd ?? (cost ? all.processed : local ? localTotals(local.buckets, 'usd').processed : 0);
  const format = cost ? usd : compactNumber.format;
  const amount = cost ? totalUsd : tokens;
  const first = dateLabel(days[0]!.day), last = dateLabel(days.at(-1)!.day);
  const visible = providers.filter(p => !hidden.includes(p.provider));
  const show = (id: string) => !visible.length || !hidden.includes(id);
  const lines = !!local;
  const max = Math.max(...days.map(d => lines
    ? Math.max(...d.values.map((n, i) => show(providers[i]!.provider) ? n ?? 0 : 0))
    : d.values.reduce<number>((n, x) => n + (x ?? 0), 0)));
  const ticks = chartTicks(max, cost);
  const ceiling = ticks[0]!;
  const metrics = [
    ['Processed tokens', compactNumber.format(tokens), tokens],
    ['Cached input', compactNumber.format(stats.cachedInput) + (inputs ? ' · ' + share(stats.cachedInput, inputs) : ''), stats.cachedInput],
    ['Uncached input', compactNumber.format(stats.uncachedInput), stats.uncachedInput],
    ...(stats.cacheWrite ? [['Cache writes', compactNumber.format(stats.cacheWrite), stats.cacheWrite] as const] : []),
    ['Output', compactNumber.format(stats.output), stats.output],
    ...(local ? [['Cache savings', usd(local.totals.cacheSavingsUsd) +
      (totalUsd > 0 ? ' · ' + (local.totals.cacheSavingsUsd / totalUsd).toFixed(1) + 'x' : ''), 'Estimate at API rates'] as const] : []),
  ] as const;

  return (
    <section className="@container text-g-ink" aria-label="Token activity" data-usage-chart>
      <div className="mb-3 flex flex-wrap items-center gap-x-2 text-faint text-g-muted">
        {selectedRemote ? dateLabel(selected!.day) : first === last ? first : first + ' to ' + last}
        {local && <span>API cost estimate from local session logs</span>}
      </div>
      <div className="grid items-start gap-4 @min-[590px]:grid-cols-[14rem_minmax(0,1fr)]">
        <div className="min-w-0">
          <p className="text-[26px] font-medium leading-tight tracking-tight tabular-nums"
            title={cost ? preciseUsd(amount) + ' API cost estimate' : amount.toLocaleString() + ' processed tokens'}>
            {format(amount)}{cost && '*'}
          </p>
          <p className="mt-1 text-faint text-g-muted">{cost ? '* If billed at full API rate' : 'Input, cache and output tokens'}</p>
          <div className="mt-2 space-y-0.5">
            {providers.map((p, i) => {
              const value = selectedRemote ? selected!.values[i] : p.processed;
              const on = show(p.provider);
              const name = p.provider === 'claude' ? 'Claude Code' : PROVIDERS[p.provider] ?? p.provider;
              return (
                <button type="button" key={p.provider} data-usage-provider={p.provider} aria-pressed={on}
                  className={cn('flex w-full items-center gap-1.5 rounded-input px-1 py-1 text-[11px] tabular-nums focus-visible:glass-focus',
                    lines && 'enabled:hover:glass-row-hover', !on && 'opacity-50')}
                  disabled={!lines || on && visible.length <= 1} title={lines ? (on ? 'Hide ' : 'Show ') + name + ' in chart' : undefined}
                  onClick={() => setHidden(on ? [...hidden, p.provider] : hidden.filter(id => id !== p.provider))}>
                  <span className="size-2 shrink-0 rounded-[2px]" style={{ background: colorFor(p.provider) }} />
                  <ProviderIcon id={p.provider} /><span className="truncate">{name}</span>
                  <span className="ms-auto">{value == null ? 'No data' : format(value)}</span>
                  <span className="w-8 text-end text-g-muted">{value == null ? '' : share(value, amount)}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex h-36 min-w-0 gap-2 text-faint tabular-nums text-g-muted" aria-label={cost ? 'Daily API cost estimate' : 'Daily processed tokens'}>
          <div className="flex flex-col items-end justify-between pb-5" aria-hidden>
            {ticks.map(value => <span key={value}>{format(value)}</span>)}
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="relative mt-2 flex flex-1">
              <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden
                viewBox={'0 0 ' + days.length + ' 100'} preserveAspectRatio="none">
                {ticks.map((value, i) => <path key={value} d={'M0 ' + i * 100 / 3 + 'H' + days.length} stroke="var(--g-line)" vectorEffect="non-scaling-stroke" />)}
                {lines && providers.map(({ provider }, i) => {
                  if (!show(provider)) return null;
                  const d = chartCurve(days.map(day => day.values[i] ?? 0), ceiling);
                  return <g key={provider} data-usage-series={provider}>
                    <path d={d + ' V100 H0.5 Z'} fill={colorFor(provider)} opacity="0.1" />
                    <path d={d} stroke={colorFor(provider)} fill="none" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                  </g>;
                })}
              </svg>
              {days.map(({ day, values }) => {
                const detail = [dateLabel(day), ...values.map((n, i) => {
                  const id = providers[i]!.provider;
                  return (PROVIDERS[id] ?? id) + ' ' + (n === null ? 'unreported' : cost ? preciseUsd(n) : n.toLocaleString());
                })].join('\n');
                return (
                  <button type="button" key={day} data-usage-day={day} title={detail} aria-label={detail} aria-pressed={selected?.day === day}
                    className="relative flex min-w-0 flex-1 flex-col items-center justify-end hover:bg-g-card-2 aria-pressed:bg-g-card-2 focus-visible:glass-focus"
                    onClick={() => selectDay(selected?.day === day ? null : day)}>
                    {selected?.day === day && <span className="absolute inset-y-0 left-1/2 border-s border-dashed border-g-muted" />}
                    {!lines && <span className="flex h-full w-[70%] max-w-14 flex-col-reverse overflow-hidden rounded-t-sm">
                      {values.map((v, i) => v !== null && v > 0 && (
                        <span key={i} style={{ height: 100 * v / ceiling + '%', minHeight: 1, background: colorFor(providers[i]!.provider) }} />
                      ))}
                    </span>}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex justify-between gap-1" aria-hidden>
              <span>{first}</span>{days.length > 2 && <span>{dateLabel(days[Math.floor(days.length / 2)]!.day)}</span>}
              {first !== last && <span>{last}</span>}
            </div>
          </div>
        </div>
      </div>
      {selected && <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-input bg-g-well px-3 py-2 text-cap tabular-nums" data-usage-selected-day>
        <strong>{dateLabel(selected.day)}</strong>
        {selectedLocal && <>
          {Object.entries(selectedLocal.agents).map(([id, row]) => <span key={id} className="inline-flex items-center gap-1.5 text-g-muted">
            <ProviderIcon id={id} />{PROVIDERS[id] ?? id} {usd(row.usd)} · {compactNumber.format(row.tokens)}
          </span>)}
          <span>{usd(selectedLocal.usd)} · {compactNumber.format(selectedLocal.tokens)} tokens</span>
        </>}
        <button type="button" className="ms-auto text-g-accent hover:underline focus-visible:glass-focus" onClick={() => selectDay(null)}>All days</button>
      </div>}
      <dl data-usage-metrics className="mt-4 grid grid-cols-3 gap-3 border-y border-g-line py-2.5 @min-[750px]:grid-flow-col @min-[750px]:auto-cols-fr @min-[750px]:grid-cols-none">
        {metrics.map(([label, value, title]) => <div key={label} title={title.toLocaleString()}>
          <dt className="text-faint text-g-muted">{label}</dt>
          <dd className="mt-0.5 text-body font-medium tabular-nums">{value}</dd>
        </div>)}
      </dl>
      {local && <Breakdowns local={local} totalUsd={totalUsd} tokens={tokens} />}
    </section>
  );
}

const readHistory = historyByReport(days => founderos.usageHistory(days));

type PanelProps = { history: UsageHistory[]; localAvailable: boolean; fetchedAt: string };
export function HistoryPanel({ history, localAvailable, fetchedAt }: PanelProps) {
  const [local, setLocal] = useState(localAvailable);
  const [days, setDays] = useState<UsageRange>(30);
  const [cost, setCost] = useState(true);
  const [loaded, setLoaded] = useState<{ days: UsageRange; fetchedAt: string; data: LocalHistory | null }>();
  const showLocal = local && localAvailable;
  const data = loaded?.days === days && loaded.fetchedAt === fetchedAt ? loaded.data : undefined;
  useEffect(() => {
    if (!showLocal || data !== undefined) return;
    let current = true;
    void readHistory(days, fetchedAt).then(result => {
      if (current) setLoaded({ days, fetchedAt, data: result });
    });
    return () => { current = false; };
  }, [days, showLocal, fetchedAt, data]);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {localAvailable ? <div role="group" aria-label="History source" className="flex rounded-input bg-g-well p-0.5">
          <button type="button" className={choice(local)} onClick={() => setLocal(true)} aria-pressed={local}>This Mac</button>
          <button type="button" className={choice(!local)} onClick={() => setLocal(false)} aria-pressed={!local}>All devices</button>
        </div> : <h3 className="text-body font-medium">All devices</h3>}
        {showLocal ? <>
          <div role="group" aria-label="Chart units" className="ms-auto flex rounded-input bg-g-well p-0.5">
            <button type="button" data-usage-unit="cost" className={choice(cost)} onClick={() => setCost(true)} aria-pressed={cost}>Cost</button>
            <button type="button" data-usage-unit="tokens" className={choice(!cost)} onClick={() => setCost(false)} aria-pressed={!cost}>Tokens</button>
          </div>
          <div role="group" aria-label="History range" className="flex rounded-input bg-g-well p-0.5">
            {([7, 30, 90] as const).map(n => <button key={n} type="button" data-usage-range={n} className={choice(n === days)}
              onClick={() => setDays(n)} aria-pressed={n === days}>{n}d</button>)}
          </div>
        </> : <span className="ms-auto text-cap text-g-muted">FounderOS · Device-local dates</span>}
      </div>
      {showLocal && !data ? (
        <p className="rounded-nested bg-g-well p-4 text-cap text-g-muted" role="status">
          {data === undefined ? 'Reading local history…' : 'Local history unavailable. Try Refresh or select All devices.'}
        </p>
      ) : <TokenActivity key={showLocal ? days : 'all'} history={history} local={showLocal && data || undefined} cost={showLocal && cost} />}
    </>
  );
}
