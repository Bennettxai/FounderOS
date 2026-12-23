import { Dialog } from '@base-ui/react/dialog';
import { ChartNoAxesColumn, ChevronRight, Clock3, Eye, EyeOff, RefreshCw, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import type { UsagePlan, UsageReport } from '../../shared/usage';
import { founderos } from '../api';
import { countdown, liveWindows, planRings } from './plan-usage';
import { HardwarePanel } from './HardwarePanel';
import { COLORS, HistoryPanel, ProviderIcon, PROVIDERS } from './UsageChart';

const RINGS_KEY = 'founderos.usage.rings';
const percent = (n: number) => n > 0 && n < 0.1 ? '<0.1%' : Math.round(n * 10) / 10 + '%';
const quotaColor = (n: number, fallback: string) => n >= 90 ? 'var(--g-err)' : n >= 75 ? 'var(--g-warn)' : fallback;
const mask = (s: string) => s.replace(/[^\s@]+@[^\s@]+/g, 'Hidden account');
const control = 'glass-row glass-transition inline-flex h-8 items-center justify-center gap-1.5 rounded-input px-2 text-cap text-g-muted hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-50';

function Ring({ id, value }: { id: string; value: number }) {
  return (
    <span className="relative grid size-7 shrink-0 place-items-center" aria-hidden>
      <svg viewBox="0 0 32 32" className="absolute inset-0 size-full -rotate-90" fill="none" strokeWidth="2.7">
        <circle cx="16" cy="16" r="14" stroke="var(--g-track-soft)" />
        {value > 0 && <circle cx="16" cy="16" r="14" pathLength="100" strokeDasharray={value + ' 100'}
          strokeLinecap="round" stroke={quotaColor(value, COLORS[id] ?? 'var(--dashboard-blue)')} />}
      </svg>
      <ProviderIcon id={id} />
    </span>
  );
}

export function PlanCards({ plans, showEmails, now }: { plans: UsagePlan[]; showEmails: boolean; now: number }) {
  const text = (s: string) => showEmails ? s : mask(s);
  return (
    <div className="grid grid-cols-2 items-start gap-3">
      {plans.map((plan, i) => {
        const windows = liveWindows(plan, now);
        const status = plan.status === 'stale' ? 'Refreshes when ' + (plan.provider === 'claude' ? 'Claude Code' : PROVIDERS[plan.provider] ?? plan.provider) + ' next runs'
          : plan.status === 'signed_out' ? 'Signed out'
          : plan.status === 'expired' ? 'Sign-in expired' : plan.status === 'offline' ? 'Offline'
          : plan.provider === 'ollama' && plan.status === 'ok' ? 'Online · No reported limit' : 'Quota unavailable';
        return (
          <article key={i} data-usage-plan={plan.provider} className="min-w-0 rounded-nested border border-g-line bg-g-card-2 p-4">
            <div className="flex items-center gap-2 text-body">
              <ProviderIcon id={plan.provider} />
              <strong className="min-w-0 truncate font-medium" title={text(plan.label)}>{text(plan.label)}</strong>
              {plan.active && plan.source === 'paradev' && <span className="text-faint text-g-ok">Default</span>}
              {(plan.source === 'paradev' ? plan.loginActive : plan.active) && <span className="text-faint text-g-ok">Active</span>}
              {plan.plan && <span className="ms-auto max-w-[54%] truncate rounded-md bg-g-well px-2 py-1 text-faint text-g-muted" title={text(plan.plan)}>{text(plan.plan)}</span>}
            </div>
            {plan.account && <p className="mt-1.5 truncate text-cap text-g-muted">{showEmails ? plan.account : 'Email hidden'}</p>}
            {plan.source === 'device' && !!windows.length &&
              <p className="mt-1.5 text-cap text-g-muted">Latest device reading · Account unknown</p>}
            {plan.source === 'profile' && <p className="mt-1.5 text-cap text-g-muted">Local profile</p>}
            {!!windows.length && <p className="mt-1 text-faint text-g-muted">
              {plan.capturedAt ? <>Reported <time dateTime={plan.capturedAt}>{new Date(plan.capturedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time></>
                : 'Time unavailable'}
            </p>}
            {!windows.length && <p className="mt-2.5 text-cap text-g-muted">{status}</p>}
            {windows.map((w, j) => {
              const left = countdown(w.resetsAt, now);
              return (
                <div key={j} className="mt-3 grid grid-cols-[minmax(0,1.1fr)_minmax(50px,1fr)_46px_72px] items-center gap-2 text-cap tabular-nums">
                  <span className="truncate text-g-muted" title={text(w.label)}>{text(w.label)}</span>
                  <div role="meter" aria-label={text(w.label)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={w.usedPercent}
                    className="h-1.5 overflow-hidden rounded-full bg-[var(--g-track-soft)]">
                    <div className="h-full rounded-full" style={{ width: w.usedPercent + '%', background: quotaColor(w.usedPercent, 'var(--dashboard-blue)') }} />
                  </div>
                  <span className="text-end">{percent(w.usedPercent)}</span>
                  {left && <span className="flex items-center justify-end gap-1 text-faint text-g-muted" title={'Resets ' + new Date(w.resetsAt!).toLocaleString()}>
                    <Clock3 className="size-3" />{left}
                  </span>}
                </div>
              );
            })}
          </article>
        );
      })}
      {!plans.length && <p className="text-body text-g-muted">No plan readings available</p>}
    </div>
  );
}

function useReport() {
  const [report, setReport] = useState<UsageReport>();
  const [reading, setReading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const last = useRef(0);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    setReading(true);
    try {
      setReport(await founderos.usage());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      last.current = Date.now();
      setNow(last.current);
      pending.current = false;
      setReading(false);
    }
  }, []);
  useEffect(() => {
    const tick = () => {
      if (document.hidden) return;
      setNow(Date.now());
      if (Date.now() - last.current >= 300_000) void refresh();
    };
    tick();
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [refresh]);
  const [showRings, setRings] = useState(() => {
    try { return localStorage.getItem(RINGS_KEY) !== '0'; } catch { return true; }
  });
  const toggle = () => {
    setRings(!showRings);
    try { localStorage.setItem(RINGS_KEY, showRings ? '0' : '1'); } catch { /* per-window only */ }
  };

  return { report, reading, failed, refresh, now, showRings, toggle };
}

const Usage = createContext<ReturnType<typeof useReport> | null>(null);

/** One five-minute refresh shared between Terminal settings, the rings and the pop-up. */
export function UsageProvider({ children }: { children: ReactNode }) {
  return <Usage.Provider value={useReport()}>{children}</Usage.Provider>;
}

export function UsageCenter({ compact }: { compact: boolean }) {
  const { report, now, showRings } = useContext(Usage)!;
  const rings = showRings && report ? planRings(report.plans, now) : [];
  return (
    <Dialog.Root>
      <Dialog.Trigger data-usage-trigger aria-label="Usage across plans" title="Usage across plans"
        className="glass-row mb-2 flex shrink-0 flex-col gap-1 rounded-input px-2 py-2 text-start text-cap text-g-muted hover:glass-row-hover focus-visible:glass-focus">
        <span className={cn('flex items-center gap-2', compact && 'justify-center')}>
          <ChartNoAxesColumn className="size-4" />{!compact && <>Usage<ChevronRight className="ms-auto size-3.5 text-g-dim" /></>}
        </span>
        {rings.map(({ plan, window: w }) => {
          const provider = PROVIDERS[plan.provider] ?? plan.provider;
          const source = plan.source === 'device' ? provider + ' · Latest device reading' : mask(plan.label);
          const name = source + ' · ' + mask(w.label) + ' · ' + percent(w.usedPercent) + ' used';
          return (
            <span key={plan.provider} data-quota-ring={plan.provider} title={name}
              className={cn('flex items-center gap-1.5 py-0.5 text-faint tabular-nums text-g-ink', compact && 'justify-center')}>
              <Ring id={plan.provider} value={w.usedPercent} />
              {compact ? <span className="sr-only">{name}</span> : <>
                <span className="min-w-0 flex-1 truncate">{provider}</span>
                <span className="text-g-muted">{percent(w.usedPercent)}</span>
              </>}
            </span>
          );
        })}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[90] bg-black/45 backdrop-blur-sm" />
        <Dialog.Popup data-usage-popup className="fixed start-1/2 top-1/2 z-[91] flex max-h-[90vh] w-[min(1080px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[22px] border border-g-ring bg-g-bg text-g-ink shadow-2xl outline-none">
          <UsagePanel popup />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function UsagePanel({ initialMachine = false, popup = false }: { initialMachine?: boolean; popup?: boolean }) {
  const { report, now, reading, failed, refresh, showRings, toggle } = useContext(Usage)!;
  const [machine, setMachine] = useState(initialMachine);
  const [showEmails, reveal] = useState(false);
  const Title = popup ? Dialog.Title : 'h2';
  return (
    <div className="flex min-h-0 flex-auto flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-4 border-b border-g-line px-6 py-4">
        <Title className="text-[18px] font-medium tracking-tight">Usage</Title>
        <div className="flex items-center rounded-input bg-g-well p-1" role="group" aria-label="Usage view">
          <button type="button" data-usage-tokens aria-pressed={!machine} className={cn(control, !machine && 'glass-convex text-g-ink')} onClick={() => setMachine(false)}>Token usage</button>
          <button type="button" data-usage-resources aria-pressed={machine} className={cn(control, machine && 'glass-convex text-g-ink')} onClick={() => setMachine(true)}>Machine resources</button>
        </div>
        {!machine && <button type="button" data-quota-toggle role="switch" aria-checked={showRings} onClick={toggle} className={cn(control, 'ms-auto')}>
          Show quota rings
          <span className={cn('flex w-8 rounded-full p-0.5', showRings ? 'justify-end bg-g-accent' : 'bg-[var(--g-track-soft)]')}>
            <span className={cn('size-3.5 rounded-full', showRings ? 'bg-g-ink-inverse' : 'bg-g-ink')} />
          </span>
        </button>}
        {popup && <Dialog.Close data-usage-close className={cn(control, machine && 'ms-auto')} aria-label="Close usage"><X className="size-4" /></Dialog.Close>}
      </header>
      <div key={machine ? 'hardware' : 'plans'} className="min-h-0 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] px-6 pb-6">
          {machine ? <HardwarePanel /> : <>
            <div className="flex items-center gap-2 py-3 text-cap text-g-muted">
              <p aria-live="polite" className="me-auto">
                {reading ? 'Refreshing usage…' : failed ? 'Refresh failed' : 'Updated ' + new Date(report!.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                {!reading && ' · Refreshes every 5 min'}
              </p>
              <button type="button" className={control} data-usage-emails aria-pressed={showEmails} onClick={() => reveal(!showEmails)}>
                {showEmails ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                {showEmails ? 'Hide emails' : 'Show emails'}
              </button>
              <button type="button" data-usage-refresh className={control} disabled={reading} onClick={refresh} aria-label="Refresh usage" title="Refresh usage">
                <RefreshCw className={cn('size-3.5', reading && 'motion-safe:animate-spin')} />
              </button>
            </div>
            {report && <div data-usage-report>
              <HistoryPanel history={report.history} fetchedAt={report.fetchedAt} localAvailable={report.localHistoryAvailable} />
              <div className="mb-3 mt-6 flex items-center justify-between">
                <h3 className="text-[15px] font-medium">Plans and accounts</h3>
                <span className="text-cap text-g-muted">Quota used · Time to reset</span>
              </div>
              {report.warnings.map(w => <p key={w} className="mb-2 text-cap text-g-warn">{w}</p>)}
              <PlanCards plans={report.plans} now={now} showEmails={showEmails} />
            </div>}
          </>}
        </div>
      </div>
    </div>
  );
}
