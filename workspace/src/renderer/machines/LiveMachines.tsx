import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Box, ExternalLink, LocateFixed, Maximize2, Monitor, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { MACHINE_LABELS, type Machine, type MachineInventory, type MachinePreview } from '../../shared/machines';
import type { SandboxActivity } from '../../shared/sandbox-activity';
import { founderos } from '../api';
import { useMachines } from './Machines';
import { IdleStatus, MachinePower } from './MachinePower';
import { VMEditor } from './VMEditor';

type Sample = MachinePreview | SandboxActivity;
type Activity = Extract<SandboxActivity, { ok: true }>;

/** Scope the feed to a current inventory and reset its entire state on an account change. */
export function liveKey(m: Machine | undefined, inventory: MachineInventory | undefined, account: string | null) {
  if (!m || m.state !== 'running' || !inventory?.ok || inventory.offline.includes(m.source)) return;
  if (m.source === 'miosa' && (!account || inventory.account !== account)) return;
  if (m.kind === 'vm' ? m.source !== 'miosa' || !m.preview : m.source !== 'miosa' && m.source !== 'docker') return;
  return (m.source === 'miosa' ? account : 'local') + '/' + m.key;
}

// The grid and canvas share two slots. Remove queued work as soon as its tile leaves the viewport.
const queue = new Set<() => Promise<void>>();
let pending = 0;
function drain() {
  while (pending < 2 && queue.size) {
    const next = queue.values().next().value!;
    queue.delete(next);
    pending++;
    void next().finally(() => { pending--; drain(); });
  }
}

export function observeLive(host: Element, read: () => Promise<Sample>, publish: (result: Sample | null) => void) {
  let disposed = false;
  let intersecting = false;
  let visible = false;
  let reading = false;
  let generation = 0;
  let delay = 5000;
  let timer: ReturnType<typeof setTimeout>;
  let expiry: ReturnType<typeof setTimeout>;
  function enqueue() {
    if (!visible || reading) return;
    queue.add(capture);
    drain();
  }
  async function capture() {
    if (document.hidden) return;
    const start = generation;
    reading = true;
    let result: Sample;
    try { result = await read(); }
    catch { result = { ok: false, error: 'Live view unavailable.' }; }
    reading = false;
    if (!visible || document.hidden) return;
    if (start !== generation) return enqueue();
    clearTimeout(expiry);
    publish(result);
    if (result.ok && (!('live' in result) || result.live)) {
      delay = 5000;
      expiry = setTimeout(() => publish(null), 15000);
    } else delay = Math.min(delay * 2, 30000);
    timer = setTimeout(enqueue, delay);
  }
  function pause() {
    visible = false;
    generation++;
    clearTimeout(timer);
    clearTimeout(expiry);
    queue.delete(capture);
  }
  function update() {
    const next = intersecting && !document.hidden;
    if (next === visible) return;
    if (!next) { pause(); publish(null); return; }
    visible = true;
    delay = 5000;
    enqueue();
  }
  const observer = new IntersectionObserver(entries => {
    if (disposed) return;
    intersecting = !!entries.at(-1)?.isIntersecting;
    update();
  });
  observer.observe(host);
  document.addEventListener('visibilitychange', update);
  return () => {
    disposed = true;
    pause();
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
  };
}

const formatTime = (value: number | string) => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const cpu = (value: number | null) => value === null ? 'N/A' : value > 0 && value < 0.1 ? '<0.1%' : Number(value.toFixed(1)) + '%';
function memory(bytes: number | null) {
  if (bytes === null) return 'N/A';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const index = Math.floor(Math.log2(Math.max(bytes, 1)) / 10);
  return Number((bytes / (1024 ** index)).toFixed(1)) + ' ' + units[index];
}

export function SandboxStats({ data, source }: { data: Activity; source: Machine['source'] }) {
  if (!data.live) return <p role="status" data-live-error className="m-auto px-4 text-center">
    Waiting for live activity.{data.sampledAt && ' Last sample at ' + formatTime(data.sampledAt) + '.'}
  </p>;
  const { cpuPercent, memoryBytes, memoryLimitBytes, processCount, processes, sampledAt } = data;
  const rows = [...processes].sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1) || (b.memoryBytes ?? -1) - (a.memoryBytes ?? -1));
  return <div data-live-activity className="flex min-h-0 flex-1 flex-col tabular-nums">
    <div className="flex flex-wrap items-center justify-between gap-x-2 px-3 pt-2">
      <span className="font-medium text-g-ink">{processCount === null ? 'Processes unavailable' :
        processCount + (data.truncated && source === 'miosa' ? '+' : '') + (processCount === 1 ? ' process' : ' processes')}</span>
      {sampledAt && <time dateTime={sampledAt} title="Last sample">{formatTime(sampledAt)}</time>}
    </div>
    {(cpuPercent !== null || memoryBytes !== null) && <div className="flex flex-wrap gap-x-4 px-3 pt-1">
      {cpuPercent !== null && <span>CPU <span className="text-g-ink">{cpu(cpuPercent)}</span></span>}
      {memoryBytes !== null && <span>Memory <span className="text-g-ink">{memory(memoryBytes)}</span>
        {memoryLimitBytes !== null && ' / ' + memory(memoryLimitBytes)}</span>}
    </div>}
    {rows.length ? <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-1">
      <table aria-label="Sandbox processes" className="w-full text-end [&_th]:font-normal [&_td]:py-1 [&_th]:py-1.5">
        <thead className="sticky top-0 bg-g-bg">
          <tr><th className="text-start">Process</th>
            <th title={source === 'docker' ? 'Average over the lifetime of the process' : '100% represents one CPU core'}>
              {source === 'docker' ? 'Avg. CPU' : 'CPU'}</th><th>Memory</th></tr>
        </thead>
        <tbody className="divide-y divide-g-line text-g-ink">{rows.map((process, i) =>
          <tr key={i}><td className="text-start font-mono">{process.name}</td>
            <td>{cpu(process.cpuPercent)}</td><td>{memory(process.memoryBytes)}</td></tr>)}
        </tbody>
      </table>
      {data.truncated && <p className="py-1">Showing the first {rows.length} processes.</p>}
    </div> : processCount === 0 && <p className="m-auto">No processes running.</p>}
  </div>;
}

/** A read-only feed shared by the Computers grid and the opt-in canvas view. */
export function LiveFeed({ machine }: { machine: Machine }) {
  const host = useRef<HTMLDivElement>(null);
  const [sample, setSample] = useState<{ value: Sample; received: number } | null>(null);
  const { key, kind } = machine;
  const desktop = kind === 'vm';
  useEffect(() => observeLive(host.current!,
    () => desktop ? founderos.machines.preview(key) : founderos.machines.activity(key),
    value => setSample(value ? { value, received: Date.now() } : null)), [key, desktop]);
  const result = sample?.value;
  return <div ref={host} className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-g-well text-cap text-g-muted">
    {!result ? <p className="m-auto">{desktop ? 'Fetching desktop…' : 'Reading activity…'}</p>
      : !result.ok ? <p role="status" data-live-error data-preview-error={desktop || undefined} className="m-auto px-4 text-center">
        {result.error} Retrying…
      </p> : 'image' in result ? <>
        <img src={result.image} data-live-desktop alt={machine.name + ' desktop preview'} draggable={false}
          onError={() => setSample(current => current === sample ?
            { value: { ok: false, error: 'Could not display preview.' }, received: Date.now() } : current)}
          className="pointer-events-none size-full min-h-0 bg-black/80 object-contain" />
        <time className="pointer-events-none absolute end-2 bottom-2 rounded-sm bg-black/70 px-1.5 py-0.5 text-white tabular-nums"
          title="Last desktop update">{formatTime(sample.received)}</time>
      </> : <SandboxStats data={result} source={machine.source} />}
  </div>;
}

const button = 'btn focus-visible:glass-focus [&_svg]:size-3.5';
function LiveTile({ machine, focused, onFocus }: { machine: Machine; focused: boolean; onFocus(): void }) {
  const { placed, place, allowed } = useMachines();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const { key, kind, name } = machine;
  const desktop = kind === 'vm';
  const here = placed.includes(key);
  const Icon = desktop ? Monitor : Box;
  async function open() {
    setOpening(true);
    setError('');
    try {
      const result = await founderos.machines.act({ key, action: 'open' });
      if (!result.ok) setError(result.error);
    } catch { setError('Could not open desktop.'); }
    finally { setOpening(false); }
  }
  return <article data-live-machine={key} data-live-kind={kind} aria-label={name}
    className="glass-face flex min-h-0 min-w-0 flex-col overflow-hidden rounded-card text-cap text-g-muted">
    <header className="flex items-center gap-2.5 px-3 py-2">
      <Icon className="size-4 shrink-0" />
      <h3 className="min-w-0 flex-1 truncate text-body font-medium text-g-ink" title={name}>{name}</h3>
      <IdleStatus idle={machine.idle} />
      {desktop && <VMEditor vm={machine} compact />}
      <button type="button" className={button} onClick={onFocus} data-live-focus={!focused || undefined}
        data-live-back={focused || undefined} aria-label={focused ? 'Back to all machines' : 'Focus ' + name}>
        {focused ? <><ArrowLeft /> All machines</> : <><Maximize2 /> Focus</>}
      </button>
    </header>
    <div className={cn('flex flex-col border-y border-g-line', focused ? 'min-h-0 flex-1' : 'aspect-video min-h-44')}>
      <LiveFeed machine={machine} />
    </div>
    {error && <p role="alert" className="px-3 pt-2 text-g-warn">{error}</p>}
    <footer className="flex flex-wrap items-center gap-1.5 px-3 py-2">
      <span className="me-auto flex items-center gap-1.5" title="Running"><span className="dot" data-tone="ok" />{MACHINE_LABELS[machine.source]}</span>
      <MachinePower key={machine.key + machine.state} machine={machine} />
      {desktop && <button type="button" className={button} disabled={opening} data-live-open onClick={() => void open()}>
        <ExternalLink />{opening ? 'Opening…' : 'Open desktop'}</button>}
      <button type="button" className={button} data-live-place={here ? 'locate' : 'add'} disabled={!allowed(key)} onClick={() => place(key)}
        aria-label={(here ? 'Locate ' : 'Add ') + name + ' on the canvas'}>
        {here ? <><LocateFixed /> Locate</> : <><Plus /> Add to canvas</>}
      </button>
    </footer>
  </article>;
}

export function LiveMachines({ machines }: { machines: Machine[] }) {
  const { active, inventory, account, byKey } = useMachines();
  const [focus, setFocus] = useState<string>();
  const rows = machines.flatMap(({ key }) => {
    const machine = byKey.get(key);
    const id = liveKey(machine, inventory, account);
    return id && machine ? [{ id, machine }] : [];
  });
  const selected = rows.find(row => row.id === focus);
  useEffect(() => { if (!selected) setFocus(undefined); }, [selected?.id]);
  if (!active) return null;
  if (!rows.length) return <p data-live-machines role="status" className="p-6 text-center text-cap text-g-muted">
    {!inventory ? 'Checking machines…' : !inventory.ok ? inventory.error :
      'No running desktops or sandboxes with live access match this view.'}
  </p>;
  return <section data-live-machines aria-label="Live machines"
    className={cn('grid min-h-64 flex-1 gap-3 overflow-y-auto p-1',
      selected ? 'grid-rows-[minmax(0,1fr)]' : 'grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] content-start')}>
    {(selected ? [selected] : rows).map(({ id, machine }) =>
      <LiveTile key={id} machine={machine} focused={!!selected} onFocus={() => setFocus(selected ? undefined : id)} />)}
  </section>;
}
