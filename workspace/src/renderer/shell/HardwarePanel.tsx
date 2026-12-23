import { ArrowDown, ArrowUp, ChevronRight, Cpu, Gpu, Laptop, MemoryStick, Monitor, Pause, Play, Plus, Search, X } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { SSH_TARGET, type HardwareReading, type HardwareResult, type ResourceUse, type Workload } from '../../shared/hardware';
import { founderos } from '../api';

const HOSTS = 'founderos.hardware.hosts';
const control = 'glass-row glass-transition inline-flex h-8 items-center justify-center gap-1.5 rounded-input px-2 text-cap text-g-muted hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-50';
const panel = 'min-w-0 rounded-nested border border-g-line bg-g-card-2 p-4';
const percent = (n: number | null) => n === null ? 'N/A' : n > 0 && n < 0.1 ? '<0.1%' : Math.round(n * 10) / 10 + '%';
const size = (n: number) => n >= 1024 ** 3 ? Math.round(n / 1024 ** 3 * 10) / 10 + ' GB' :
  n >= 1024 ** 2 ? Math.round(n / 1024 ** 2) + ' MB' : Math.round(n / 1024) + ' KB';
const columns = { cpu: 'CPU', gpu: 'GPU share', memory: 'Resident' };
const colors = { cpu: '#68b4f8', gpu: 'var(--dashboard-blue)', memory: '#e7ad62' };
type Metric = keyof typeof columns;
type Filter = { metric: Metric; descending: boolean; query: string; session: boolean };

export function readTargets(saved: string | null, suggested: string | null): string[] {
  if (saved === null) return suggested && SSH_TARGET.test(suggested) ? [suggested] : [];
  try {
    const list: unknown = JSON.parse(saved);
    return Array.isArray(list) ? [...new Set(list.filter((s): s is string => typeof s === 'string' && SSH_TARGET.test(s)))] : [];
  } catch { return []; }
}

export function workloadRows(jobs: Workload[], { metric, descending, query, session }: Filter) {
  const needle = query.trim().toLowerCase();
  const matches = (s: string) => s.toLowerCase().includes(needle);
  return jobs.filter(job => (!session || job.kind === 'workspace') && (!needle ||
    matches(job.name) || matches(job.project ?? '') || job.processes.some(p => matches(p.name) || matches(String(p.pid)))))
    .sort((a, b) => {
      const x = a[metric], y = b[metric];
      if (x === y) return a.name.localeCompare(b.name);
      if (x === null || y === null) return x === null ? 1 : -1;
      return descending ? y - x : x - y;
    });
}

function Bar({ value, metric }: { value: number | null; metric: Metric }) {
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--g-track-soft)]" aria-hidden>
      {value !== null && <div className="h-full rounded-full motion-safe:transition-[width]"
        style={{ width: Math.min(100, value) + '%', backgroundColor: colors[metric] }} />}
    </div>
  );
}

function Counters({ job, ram }: { job: ResourceUse; ram: number }) {
  return <>{(Object.keys(columns) as Metric[]).map(metric => (
    <td key={metric} className="py-1.5 ps-3">
      <div className="flex items-center gap-2">
        <span className="hidden flex-1 @min-[680px]:block"><Bar metric={metric} value={metric === 'memory' ? 100 * job.memory / ram : job[metric]} /></span>
        <span className="ms-auto w-[62px]">{metric === 'memory' ? size(job.memory) : percent(job[metric])}</span>
      </div>
    </td>
  ))}</>;
}

export function HardwareDetails({ reading }: { reading: HardwareReading }) {
  const { cores, cpu, gpus, memory, workloads, uptime } = reading;
  const [metric, sort] = useState<Metric>('cpu');
  const [descending, descend] = useState(true);
  const [query, search] = useState('');
  const [session, sessionsOnly] = useState(false);
  const [expanded, expand] = useState('');
  const [all, showAll] = useState(false);
  const rows = workloadRows(workloads, { metric, descending, query, session });
  const hours = Math.floor(uptime / 3600);
  const used = 100 * memory.used / memory.total;
  return (
    <div className="@container tabular-nums">
      <div className="mb-3 mt-5 flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-[16px] font-medium">{reading.model}</h3>
        <span className="break-all text-cap text-g-muted">{reading.host}</span>
        <span className="ms-auto text-cap text-g-muted">Up {Math.floor(hours / 24)}d {hours % 24}h</span>
      </div>
      <div className="grid gap-3 @min-[650px]:grid-cols-3">
        <section className={panel}>
          <div className="flex items-center gap-2 text-cap"><Cpu className="size-4" color={colors.cpu} />CPU
            <span className="ms-auto text-g-muted">{cores.length} cores</span></div>
          <div className="mb-2 mt-3 text-[22px] font-medium">{percent(cpu)}</div>
          {cores.some(n => n !== null) ? <div className="flex h-9 gap-0.5">
            {cores.map((n, i) => {
              const label = 'Core ' + (i + 1);
              return <div key={i} data-cpu-core={i} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
                aria-valuenow={n ?? undefined} title={label + ' · ' + percent(n)}
                className="flex min-w-0 flex-1 items-end overflow-hidden rounded-sm bg-[var(--g-track-soft)]">
                <div className="w-full rounded-sm motion-safe:transition-[height]" style={{ height: (n ?? 0) + '%', background: colors.cpu }} />
              </div>;
            })}
          </div> : <p className="text-cap text-g-muted">{cpu === null ? 'Sampling cores…' : 'Overall CPU activity'}</p>}
        </section>
        {gpus.length === 0 && <div className={panel}><Gpu className="mb-3 size-4" color={colors.gpu} />GPU counters unavailable</div>}
        {gpus.map((gpu, i) => (
          <section key={i} className={panel}>
            <div className="flex items-center gap-2 text-cap"><Gpu className="size-4 shrink-0" color={colors.gpu} />
              <span className="truncate" title={gpu.name}>{gpu.name}</span>
              {gpu.cores !== null && <span className="ms-auto shrink-0 text-g-muted">{gpu.cores} cores</span>}</div>
            <div className="mb-2 mt-3 text-[22px] font-medium">{percent(gpu.busy)}</div>
            <Bar metric="gpu" value={gpu.busy} />
            <div className="mt-2 flex flex-wrap gap-x-3 text-cap text-g-muted">
              {gpu.renderer != null && <span>Renderer {percent(gpu.renderer)}</span>}
              {gpu.tiler != null && <span>Tiler {percent(gpu.tiler)}</span>}
              {gpu.memory && <span>{size(gpu.memory.used)} of {size(gpu.memory.total)} VRAM</span>}
            </div>
          </section>
        ))}
        <section className={panel}>
          <div className="flex items-center gap-2 text-cap"><MemoryStick className="size-4" color={colors.memory} />RAM
            <span className="ms-auto text-g-muted">{size(memory.total)}</span></div>
          <div className="mb-2 mt-3 flex items-baseline gap-2 text-[22px] font-medium">{size(memory.used)}
            <span className="text-cap text-g-muted">{percent(used)}</span></div>
          <Bar metric="memory" value={used} />
          <div className="mt-2 flex flex-wrap gap-x-3 text-cap text-g-muted">
            {memory.wired !== null && <span>Wired {size(memory.wired)}</span>}
            {memory.compressed !== null && <span>Compressed {size(memory.compressed)}</span>}
            {memory.wired === null && <span>Available {size(memory.total - memory.used)}</span>}
          </div>
        </section>
      </div>
      <div className="mb-2 mt-6 flex flex-wrap items-center gap-2">
        <h3 className="me-auto text-[15px] font-medium">Workloads <span className="ms-1 text-cap text-g-muted">{rows.length}</span></h3>
        {workloads.some(w => w.kind === 'workspace') || session ? (
          <button type="button" aria-pressed={session} onClick={() => sessionsOnly(!session)}
            className={cn(control, session && 'glass-convex text-g-ink')}>Workspaces only</button>
        ) : null}
        <label className="flex items-center gap-2 rounded-input border border-g-line bg-g-well px-2 text-cap focus-within:glass-focus">
          <Search className="size-3.5 text-g-muted" />
          <input type="search" aria-label="Filter workloads" placeholder="Name or process ID" className="h-8 w-36 outline-none"
            value={query} onChange={e => search(e.currentTarget.value)} />
        </label>
      </div>
      <p className="mb-2 text-cap text-g-muted">CPU uses total capacity. GPU share compares measured process activity. Resident memory can include shared pages.</p>
      <table className="w-full table-fixed text-end text-cap" aria-label="Workloads">
        <thead className="border-b border-g-line text-g-muted">
          <tr><th scope="col" className="text-start font-medium">Name</th>
          {(Object.keys(columns) as Metric[]).map(key => (
            <th key={key} scope="col" className="w-[23%] text-end font-medium"
              aria-sort={key !== metric ? 'none' : descending ? 'descending' : 'ascending'}>
              <button type="button" className={cn(control, 'pe-0')} onClick={() => { sort(key); descend(metric !== key || !descending); }}>
                {key === metric && (descending ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}{columns[key]}
              </button>
            </th>
          ))}</tr>
        </thead>
        <tbody>
          {rows.slice(0, all ? rows.length : 12).map(job => {
            const key = JSON.stringify([job.kind, job.project, job.name]);
            const name = job.project ? job.project + ' / ' + job.name : job.name;
            return (
              <Fragment key={key}>
                <tr data-workload={job.kind} className="border-b border-g-line hover:bg-g-card-2">
                  <th scope="row" className="text-start font-normal">
                    <button type="button" aria-expanded={key === expanded} onClick={() => expand(expanded === key ? '' : key)}
                      title={name} className="flex h-9 w-full items-center gap-1.5 rounded text-start focus-visible:glass-focus">
                      <ChevronRight className={cn('size-3.5 shrink-0 text-g-muted glass-transition', key === expanded && 'rotate-90')} />
                      <span className={cn('truncate', job.kind === 'workspace' && 'font-medium text-g-accent')}>{name}</span>
                      <span className="shrink-0 text-faint text-g-muted">{job.processes.length}</span>
                    </button>
                  </th>
                  <Counters job={job} ram={memory.total} />
                </tr>
                {expanded === key && job.processes.map(p => (
                  <tr key={p.pid} data-process={p.pid} className="bg-g-well text-g-muted">
                    <th scope="row" className="ps-5 text-start font-normal"><div className="flex gap-2">
                      <span className="truncate" title={p.name}>{p.name}</span><span>#{p.pid}</span>
                    </div></th>
                    <Counters job={p} ram={memory.total} />
                  </tr>
                ))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {!rows.length && <p className="py-6 text-center text-body text-g-muted">No matching workloads</p>}
      {rows.length > 12 && <button type="button" className={cn(control, 'mt-2')} onClick={() => showAll(!all)}>
        {all ? 'Show fewer' : 'Show all ' + rows.length + ' workloads'}
      </button>}
    </div>
  );
}

function useMachines(targets: string[], paused: boolean) {
  const [readings, update] = useState(new Map<string, HardwareResult>());
  const [visible, show] = useState(true);
  useEffect(() => {
    update(last => new Map([...last].filter(([host]) => !host || targets.includes(host))));
  }, [targets]);
  useEffect(() => {
    const check = () => show(!document.hidden);
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);
  useEffect(() => {
    if (paused || !visible || document.hidden) return;
    let stopped = false;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    async function sample(target: string) {
      const result = await founderos.hardware(target || null).catch(() => ({ ok: false as const, error: 'Could not read hardware.' }));
      if (stopped) return;
      update(previous => new Map(previous).set(target, result));
      const delay = !result.ok ? 12_000 : result.reading.cpu === null ? 1100 : target ? 4000 : 2000;
      timers.set(target, setTimeout(() => sample(target), delay));
    }
    for (const target of ['', ...targets]) void sample(target);
    return () => { stopped = true; timers.forEach(timer => clearTimeout(timer)); };
  }, [targets, paused, visible]);
  return readings;
}

export function HardwarePanel() {
  const [targets, setTargets] = useState<string[]>([]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [selected, select] = useState('');
  const [adding, add] = useState(false);
  const [input, change] = useState('');
  const [paused, pause] = useState(false);
  const readings = useMachines(targets, paused);
  const current = readings.get(selected);
  const target = input.trim();
  const duplicate = targets.includes(target);
  useEffect(() => {
    let stopped = false;
    void founderos.hardwareSources().catch(() => ({ aliases: [], suggested: null })).then(sources => {
      if (stopped) return;
      setAliases(sources.aliases);
      let hosts = null;
      try { hosts = localStorage.getItem(HOSTS); } catch { /* local preferences disabled */ }
      setTargets(readTargets(hosts, sources.suggested));
    });
    return () => { stopped = true; };
  }, []);
  function save(list: string[]) {
    setTargets(list);
    try { localStorage.setItem(HOSTS, JSON.stringify(list)); } catch { /* this window only */ }
  }
  return (
    <section data-usage-machine>
      <header className="flex flex-wrap items-center gap-2 py-3">
        <span className="me-auto flex items-center gap-2 text-cap text-g-muted">
          <span className={cn('size-2 rounded-full', paused || !current ? 'bg-g-muted' : current.ok ? 'bg-g-ok' : 'bg-g-warn')} />
          {paused ? 'Paused' : !current ? 'Connecting…' : current.ok ? 'Live' : 'Offline'}
          {current?.ok && ' · ' + new Date(current.reading.at).toLocaleTimeString()}
        </span>
        <button type="button" data-hardware-pause className={control} aria-pressed={paused} onClick={() => pause(!paused)}>
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}{paused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" data-add-hardware aria-expanded={adding} className={cn(control, 'glass-convex text-g-ink')}
          onClick={() => { add(!adding); change(''); }}>
          {adding ? 'Cancel' : <><Plus className="size-4" />Add hardware</>}
        </button>
      </header>
      {adding && <form className={cn(panel, 'mb-3')} onSubmit={e => {
        e.preventDefault();
        if (!SSH_TARGET.test(target) || duplicate) return;
        save([...targets, target]);
        select(target);
        pause(false);
        add(false);
        change('');
      }}>
        <label htmlFor="hardware-ssh" className="text-body font-medium">Mac or Linux host</label>
        <p className="mt-1 text-cap text-g-muted">Choose an SSH alias or enter a host that accepts SSH from this Mac without a password prompt. No software is installed.</p>
        <div className="mt-3 flex items-center gap-2">
          <input id="hardware-ssh" autoFocus data-hardware-target autoComplete="off" spellCheck={false}
            className="h-8 min-w-0 flex-1 rounded-input border border-g-line bg-g-well px-3 text-body outline-none focus-visible:glass-focus"
            list="hardware-aliases" placeholder="studio.local or user@host" value={input} onChange={e => change(e.currentTarget.value)} />
          <datalist id="hardware-aliases">{aliases.map(alias => <option key={alias} value={alias} />)}</datalist>
          <button type="submit" className={cn(control, 'glass-convex text-g-ink')} disabled={!SSH_TARGET.test(target) || duplicate}>Connect</button>
        </div>
        {target && (duplicate || !SSH_TARGET.test(target)) && <p className="mt-2 text-cap text-g-warn">
          {duplicate ? 'Already in your hardware list.' : 'Enter an SSH alias, hostname, or user@host.'}
        </p>}
      </form>}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,215px),1fr))] gap-2">
        {['', ...targets].map(host => {
          const status = readings.get(host);
          const data = status?.ok ? status.reading : null;
          const Icon = host ? Monitor : Laptop;
          return (
            <div key={host} className={cn('relative rounded-nested border border-g-line', host === selected && 'border-g-ring bg-g-card-2')}>
              <button type="button" aria-pressed={host === selected} onClick={() => select(host)}
                className="glass-row glass-transition w-full rounded-nested px-3 py-2.5 text-start hover:glass-row-hover focus-visible:glass-focus">
                <span className="flex items-center gap-2 pe-5 text-body font-medium"><Icon className="size-4 shrink-0 text-g-muted" />
                  <span className="truncate" title={host || 'This Mac'}>{host || 'This Mac'}</span>
                </span>
                <span className="mt-1.5 flex flex-wrap gap-x-3 text-faint tabular-nums text-g-muted">
                  {data ? <>
                    <span>CPU {percent(data.cpu)}</span>
                    {data.gpus.map((gpu, i) => <span key={i}>GPU {percent(gpu.busy)}</span>)}
                    <span>RAM {percent(100 * data.memory.used / data.memory.total)}</span>
                  </> : status ? 'Offline' : 'Waiting for data…'}
                </span>
              </button>
              {host && <button type="button" aria-label={'Remove ' + host} title="Remove from monitor" className={cn(control, 'absolute end-1 top-1')}
                onClick={() => { if (selected === host) select(''); save(targets.filter(t => t !== host)); }}><X className="size-3.5" /></button>}
            </div>
          );
        })}
      </div>
      {current?.ok ? <HardwareDetails key={selected} reading={current.reading} /> :
        <p role={current ? 'alert' : 'status'} className="py-8 text-center text-body text-g-muted">
          {current ? current.error : 'Waiting for a reading…'}
        </p>}
    </section>
  );
}
