import { ArrowLeft, Box, Cloud, LocateFixed, Monitor, Plus, RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { MACHINE_LABELS } from '../../shared/machines';
import { founderos } from '../api';
import { tokenBalance, type Usage } from './balance';
import { machineRows, machineTone } from './choices';
import { useMachines } from './Machines';
import { LiveMachines } from './LiveMachines';
import { MacVMPanel } from './MacVMPanel';
import { IdleStatus, MachinePower } from './MachinePower';
import { VMEditor } from './VMEditor';
import { machineIdentity, type DisplayMachine } from './vm-names';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });
const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const format = (value: number | null) => value === null ? 'Unavailable' : number.format(value);
const estimate = 'Assumes all remaining credits go to AI at this month’s rate. Model choices and machine costs can change the estimate.';

function activeCounts(vms: number | null, boxes: number | null) {
  return [vms !== null && format(vms) + (vms === 1 ? ' VM' : ' VMs'),
    boxes !== null && format(boxes) + (boxes === 1 ? ' sandbox' : ' sandboxes')].filter(Boolean).join(' · ');
}

export function MiosaMeter({ compact, onOpen }: { compact: boolean; onOpen(): void }) {
  const { billing, billingLoading } = useMachines();
  const usage = billing?.ok ? billing : null;
  const balance = usage && tokenBalance(usage);
  const credits = !usage ? (billingLoading ? 'Loading…' : 'Unavailable') : usage.balanceCredits === null
    ? 'No balance data' : format(usage.balanceCredits) + ' credits';
  const tokens = balance?.left != null
    ? (balance.mode === 'estimated' ? 'Est. ' : '') + short.format(balance.left) + ' tokens left' : '';
  const label = ['MIOSA', credits, tokens, 'Open Computers'].filter(Boolean).join(' · ');
  return <button type="button" data-miosa-meter onClick={onOpen} aria-label={label}
    title={label + (balance?.mode === 'estimated' ? '\n' + estimate : '')}
    className={cn('glass-row glass-transition mb-1 flex shrink-0 items-center rounded-input text-g-muted hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus',
      compact ? 'size-9 self-center justify-center' : 'w-full flex-col gap-0.5 px-2 py-1.5 text-start text-faint tabular-nums')}>
    {compact ? <Cloud className="size-4" aria-hidden /> : <>
      <span className="flex w-full flex-wrap items-baseline justify-between gap-x-1">
        <span className="font-medium text-g-ink">MIOSA</span>
        <span className="break-all">{credits}</span>
      </span>
      {tokens && <span className="w-full text-g-accent">{tokens}</span>}
    </>}
  </button>;
}

function MonthlyUsage({ usage }: { usage: Usage }) {
  const balance = tokenBalance(usage);
  const { used, left, mode } = balance;
  const month = new Date(usage.month + '-01T00:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const active = activeCounts(usage.activeVMs, usage.activeSandboxes);
  const value = 'mt-1 break-words text-[23px] leading-tight font-medium tracking-tight text-g-ink';
  return <section aria-label="MIOSA organization usage" className="glass-face rounded-card px-5 py-4 text-cap text-g-muted tabular-nums">
    <header className="flex flex-wrap items-center gap-2">
      <Cloud aria-hidden className="size-4 text-g-accent" />
      <h2 className="text-body font-medium text-g-ink">MIOSA</h2>
      {usage.plan !== 'MIOSA' && <span className="max-w-56 truncate rounded-md bg-g-well px-2 py-1 capitalize" title={usage.plan}>{usage.plan}</span>}
      <span>{month} UTC</span>
      <span className="ms-auto">{active ? 'Active in your organization · ' + active : 'Organization usage'}</span>
    </header>
    <dl className="my-4 grid grid-cols-[1fr_1fr_1.2fr_1fr] gap-4 border-y border-g-line py-4">
      <div><dt>Credits left</dt><dd data-miosa-balance className={value}>{format(usage.balanceCredits)}</dd></div>
      <div><dt>Credits used</dt><dd className={value}>{format(usage.monthCredits)}</dd>
        {usage.aiCredits !== null && <dd className="mt-1">{format(usage.aiCredits)} AI credits</dd>}</div>
      <div><dt>Tokens used</dt><dd className={value}>{format(used)}</dd>
        {used !== null && <dd className="mt-1">{format(usage.tokensIn)} in · {format(usage.tokensOut)} out</dd>}</div>
      <div><dt>{mode === 'estimated' ? 'Est. tokens left' : 'Tokens left'}</dt>
        <dd className={cn(value, left !== null && 'text-g-accent')} data-miosa-tokens={mode} title={format(left)}>
          {mode === 'estimated' && left !== null ? short.format(left) : format(left)}
        </dd>
        {mode === 'estimated' && <dd className="mt-1">
          {balance.rate.toLocaleString('en-US', { maximumSignificantDigits: 4 })} tokens per AI credit
        </dd>}</div>
    </dl>
    {usage.tokenLimit !== null ? <p>Monthly allowance of {format(usage.tokenLimit)} tokens.</p> :
      <p>{mode === 'estimated' ? estimate : 'Estimating tokens left requires a balance, AI credits spent and token usage this month.'}</p>}
  </section>;
}

function IdleSetting({ account, enabled }: { account: string; enabled: boolean }) {
  const { refresh, inventory } = useMachines();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function toggle() {
    setSaving(true);
    setError('');
    try {
      const result = await founderos.machines.act({key:account, action:enabled ? 'auto-stop-off' : 'auto-stop-on'});
      if (!result.ok) setError(result.error);
    } catch { setError('Could not save auto-stop. Refresh to check.'); }
    finally { await refresh(); setSaving(false); }
  }
  return <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-cap text-g-muted">
    <button type="button" role="switch" data-machine-auto-stop aria-checked={enabled} aria-describedby="auto-stop-detail"
      className="glass-row flex items-center gap-2 rounded-input py-1 pe-2 text-g-ink focus-visible:glass-focus"
      disabled={saving} onClick={() => void toggle()}>
      <span className={cn('flex w-8 rounded-full p-0.5',enabled ? 'justify-end bg-g-accent' : 'bg-[var(--g-track-soft)]')}>
        <span className={cn('size-3.5 rounded-full', enabled ? 'bg-g-ink-inverse' : 'bg-g-ink')} />
      </span>
      Auto-stop after 30 min idle
    </button>
    <span id="auto-stop-detail">{inventory?.ok && !inventory.account
      ? 'Checks paused. You can turn off auto-stop while MIOSA is offline.'
      : 'Only your MIOSA machines with verified inactivity while FounderOS is open.'}</span>
    {error && <span role="alert" className="text-g-warn">{error}</span>}
  </div>;
}

function MachineRow({ machine }: { machine: DisplayMachine }) {
  const { allowed, placed, place } = useMachines();
  const here = placed.includes(machine.key);
  const Icon = machine.kind === 'vm' ? Monitor : Box;
  const Action = here ? LocateFixed : Plus;
  const label = (here ? 'Locate ' : 'Add ') + machine.name + ' on the canvas';
  return <li data-computer-row={machine.kind}
    className="glass-row glass-transition flex flex-wrap items-center gap-x-3 gap-y-2 rounded-input px-3 py-2.5 text-cap text-g-muted hover:glass-row-hover">
    <div className="flex min-w-36 flex-1 items-center gap-3">
      <Icon className="size-4 shrink-0" aria-hidden />
      <div className="min-w-0">
        <p className="truncate text-body font-medium text-g-ink" title={machineIdentity(machine)}>{machine.name}</p>
        <p className="truncate">{machine.kind === 'vm' ? 'VM' : 'Sandbox'}{machine.providerName && ' · ' + machine.providerName}{machine.detail && ' · ' + machine.detail}
          {machine.idle !== undefined && <> · <IdleStatus idle={machine.idle} /></>}</p>
      </div>
    </div>
    <span className="w-20">{MACHINE_LABELS[machine.source]}</span>
    <span className="flex w-24 items-center gap-2 capitalize"><span className="dot" data-tone={machineTone(machine.state)} />{machine.state}</span>
    <div className="ms-auto flex w-80 max-w-full flex-wrap items-center justify-end gap-1.5">
      {machine.kind === 'vm' && <VMEditor vm={machine} />}
      <MachinePower key={machine.key + machine.state} machine={machine} />
      <button type="button" className="btn justify-self-end" data-computer-place={here ? 'locate' : 'add'}
        aria-label={label} title={label} disabled={!allowed(machine.key)} onClick={() => place(machine.key)}>
        <Action className="size-3.5" aria-hidden />{here ? 'Locate' : 'Add to canvas'}
      </button>
    </div>
  </li>;
}

export function ComputersTab({ startLive = false }: { startLive?: boolean }) {
  const { billing, billingLoading, refreshBilling, reading, refresh, rows, inventory, full, macPanel, openMacs, closeMacs } = useMachines();
  const [filter, setFilter] = useState<'running' | 'all' | 'live'>(startLive ? 'live' : 'running');
  const [query, setQuery] = useState('');
  const running = rows.filter(m => m.state === 'running');
  const vmCount = running.filter(m => m.kind === 'vm').length;
  const shown = filter === 'all' ? rows : running;
  const matches = [...machineRows(shown, 'vm', query), ...machineRows(shown, 'sandbox', query)];
  const loading = reading || billingLoading;
  if (macPanel) return <div data-computers className="h-full overflow-y-auto text-body text-g-ink">
    <div className="mx-auto max-w-[1024px] px-7 pt-5 pb-4">
      <button type="button" className="btn mb-5" data-close-macs onClick={closeMacs}>
        <ArrowLeft className="size-3.5" aria-hidden />Computers
      </button>
      <MacVMPanel initialHost={macPanel.host} resizeKey={macPanel.resizeKey} />
    </div>
  </div>;
  return <div data-computers className="h-full overflow-y-auto text-body text-g-ink">
    <div className="mx-auto flex h-full max-w-[1160px] flex-col px-7 pt-5 pb-4">
      <header className="mb-4 flex items-center gap-3">
        <h1 className="flex-1 text-[21px] font-medium tracking-tight [-webkit-app-region:drag]">Computers</h1>
        {filter === 'live' ? <span className="text-cap text-g-muted">Visible previews refresh every 5s</span> :
          billing?.ok && <time className="text-cap text-g-muted" dateTime={billing.fetchedAt}>
          Usage updated {new Date(billing.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </time>}
        <button type="button" className="btn" data-open-macs onClick={() => openMacs()}>
          <Monitor className="size-3.5" aria-hidden />Mac VMs
        </button>
        <button data-computers-refresh type="button" className="btn" disabled={loading}
          onClick={() => { void refreshBilling(); void refresh(); }}>
          <RefreshCw aria-hidden className={cn('size-3.5', loading && 'motion-safe:animate-spin')} />Refresh
        </button>
      </header>
      {filter !== 'live' && (billing?.ok ? <MonthlyUsage usage={billing} /> :
        <p className="glass-face rounded-card p-5 text-g-muted" role="status">
          {billingLoading || !billing ? 'Loading MIOSA usage…' : billing.error}
        </p>)}
      {inventory?.ok && inventory.account && inventory.autoStop !== undefined &&
        <IdleSetting key={inventory.account} account={inventory.account} enabled={inventory.autoStop} />}
      {inventory?.ok && !inventory.account && inventory.savedIdleAccount &&
        <IdleSetting key={inventory.savedIdleAccount} account={inventory.savedIdleAccount} enabled />}
      <div className="mt-4 mb-3 flex flex-wrap items-center gap-3">
        <div className="me-auto">
          <h2 className="text-[16px] font-medium">Your machines</h2>
          {inventory?.ok && <p className="mt-1 text-cap text-g-muted">Running · {activeCounts(vmCount, running.length - vmCount)}</p>}
        </div>
        <div role="group" aria-label="Filter machines" className="flex rounded-input bg-g-well p-1">
          {(['running', 'all', 'live'] as const).map(id => <button type="button" key={id}
            data-computers-filter={id} aria-pressed={filter === id} onClick={() => setFilter(id)}
            className={cn('glass-transition rounded-sm px-3 py-1.5 text-cap capitalize focus-visible:glass-focus',
              filter === id ? 'glass-convex text-g-ink' : 'text-g-muted hover:text-g-ink')}>{id}</button>)}
        </div>
        <label className="flex w-[248px] items-center gap-2 rounded-input bg-g-card-2 px-3 py-2 text-g-muted focus-within:glass-focus">
          <Search aria-hidden className="size-3.5" />
          <input type="search" data-computers-search aria-label="Search machines" placeholder="Search name, provider or state"
            value={query} onChange={e => setQuery(e.target.value)} className="min-w-0 flex-1 bg-transparent text-cap text-g-ink outline-none" />
        </label>
      </div>
      {full && <p role="status" className="mb-2 text-cap text-g-warn">Canvas full. Close a card to add another.</p>}
      {inventory?.ok && !!inventory.offline.length && <p className="mb-2 text-cap text-g-muted">
        Unavailable providers · {inventory.offline.map(id => MACHINE_LABELS[id]).join(', ')}
      </p>}
      {filter === 'live' ? <LiveMachines machines={matches} /> :
        matches.length ? <ul aria-label="Your machines" className="min-h-32 flex-1 divide-y divide-g-line overflow-y-auto border-t border-g-line">
        {matches.map(machine => <MachineRow machine={machine} key={machine.key} />)}
      </ul> : <p className="border-t border-g-line py-8 text-center text-g-muted" role="status">
        {!inventory || reading ? 'Looking for machines…' : !inventory.ok ? inventory.error :
          query.trim() ? 'No machines match this search.' : filter === 'running' && rows.length
            ? 'No machines are running. Choose All to see stopped and paused machines.' : 'No machines found. Check your providers and refresh.'}
      </p>}
    </div>
  </div>;
}
