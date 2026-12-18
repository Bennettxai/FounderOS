import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Cpu, Download, HardDrive, Laptop, LocateFixed, Monitor, Plus, RefreshCw, Server, SlidersHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { macDiskWarning, macLimits, macName, MIN_MAC_DISK, type MacHost, type MacHostResult, type MacSave } from '../../shared/mac-vms';
import { founderos } from '../api';
import { machineTone } from './choices';
import { useMachines } from './Machines';
import { VMEditor } from './VMEditor';
import { displayVM, machineIdentity } from './vm-names';

type Host = Extract<MacHostResult, { ok: true }>;
type Draft = { key?: string; name: string; ramGiB: number; cpus: number };
type Pending = MacSave['action'] | 'install' | null;
const hosts = { local: 'This Mac', mini: 'Mac mini' };

function defaults(info: Host): Draft {
  const { maxGiB, maxCpus } = macLimits(info);
  return { name: '', ramGiB: Math.max(4, Math.min(8, maxGiB)), cpus: Math.max(2, Math.min(4, maxCpus)) };
}

export function macRequest(info: Host, draft: Draft): MacSave | string {
  const { ramGiB, cpus, key, name } = draft;
  const { host } = info;
  if (info.busy) return 'Another operation is in progress. This view will refresh when it finishes.';
  if (!info.installed) return 'Install Lima to manage macOS VMs.';
  const { maxGiB, maxCpus } = macLimits(info);
  if (maxGiB < 4 || maxCpus < 2) return 'Not enough capacity for a VM. The host needs to keep 8 GiB and 2 CPU cores.';
  if (!Number.isInteger(ramGiB) || ramGiB < 4 || ramGiB > maxGiB || !Number.isInteger(cpus) || cpus < 2 || cpus > maxCpus)
    return 'Adjust resources to fit this host. Up to ' + maxGiB + ' GiB and ' + maxCpus + ' vCPUs are available.';
  if (key !== undefined) {
    const vm = info.vms.find(v => v.key === key && v.name === name);
    if (vm?.state !== 'stopped') return 'Only stopped VMs can be resized. Check the list below.';
    if (vm.ramGiB === ramGiB && vm.cpus === cpus) return 'Adjust memory or vCPUs to save changes.';
    return { action: 'resize', host, key, ramGiB, cpus };
  }
  if (!info.version) return 'No compatible macOS image. Check Lima on this Mac.';
  if (info.incomplete?.includes(name)) return 'This installation is incomplete. Use a different name.';
  const storage = macDiskWarning(info.freeDiskGiB);
  if (storage) return storage;
  if (!name) return 'Enter a name to create a VM.';
  if (!macName.safeParse(name).success) return 'Start with a lowercase letter. Use lowercase letters, digits and single hyphens.';
  if (info.vms.some(vm => vm.name === name)) return 'A VM with this name already exists on this host.';
  return { action: 'create', host, name, ramGiB, cpus };
}

/** Recheck in-flight host work until it settles. A host switch disposes pending results and timers. */
export function observeMacHost(host: MacHost, publish: (result: MacHostResult) => void) {
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  async function load() {
    let result: MacHostResult;
    try {
      result = await founderos.machines.macHost(host);
      if (result.ok && result.host !== host) result = { ok: false, error: 'The host changed. Refresh to reconnect.' };
    } catch { result = { ok: false, error: 'Cannot reach ' + hosts[host] + '. Check the connection and refresh.' }; }
    if (closed) return;
    publish(result);
    if (result.ok && (result.busy || result.vms.some(vm => vm.state === 'starting' || vm.state === 'stopping'))) {
      timer = setTimeout(load, 5000);
    }
  }
  void load();
  return () => { closed = true; clearTimeout(timer); };
}

function Allocation({ info, draft }: { info: Host; draft: Draft }) {
  const guests = Math.min(info.usedGiB, info.ramGiB);
  const planned = draft.ramGiB <= macLimits(info).maxGiB ? draft.ramGiB : 0;
  const segments = [
    { id: 'guests', label: 'Other VMs', value: guests, color: 'bg-g-series-3' },
    { id: 'draft', label: draft.key ? 'Resized VM' : 'New VM', value: planned, color: 'bg-g-accent' },
    { id: 'host', label: 'Left for host', value: info.ramGiB - guests - planned, color: 'bg-g-track' },
  ];
  return <section aria-label="Projected RAM allocation" className="my-4">
    <div className="mb-2 flex flex-wrap justify-between gap-1">
      <span className="font-medium text-g-ink">{info.ramGiB} GiB total RAM</span>
      <span>Host reserve · 8 GiB and 2 cores</span>
    </div>
    <div aria-hidden className="flex h-3.5 overflow-hidden rounded-pill">
      {segments.map(s => <div key={s.id} data-mac-memory={s.id} style={{ width: s.value / info.ramGiB * 100 + '%' }}
        className={cn('motion-safe:transition-[width]', s.color)} />)}
    </div>
    <dl className="mt-2 flex flex-wrap justify-between gap-x-3 gap-y-1">
      {segments.map(s => <div className="flex items-center gap-1.5" key={s.id}>
        <dt className="flex items-center gap-1.5"><span className={cn('size-2 rounded-full', s.color)} />{s.label}</dt>
        <dd className="font-medium text-g-ink">{s.id === 'draft' && !planned ? 'Insufficient RAM' : s.value + ' GiB'}</dd>
      </div>)}
    </dl>
  </section>;
}

type FormProps = {
  info: Host; draft: Draft; onDraft(draft: Draft): void; pending: Pending; reading: boolean;
  submit(request: MacSave | 'install'): void;
};

export function MacVMForm({ info, draft, onDraft, pending, reading, submit }: FormProps) {
  const { placed, allowed, place, full, vmNames } = useMachines();
  const editor = useRef<HTMLDivElement>(null);
  const editing = draft.key && displayVM({ key: draft.key, name: draft.name }, vmNames);
  const download = info.version === '26.5' ? 'about 19.8 GB' : info.version === '15.6.1' ? 'about 16.8 GB' : 'several GB';
  const blocked = reading || !!pending || info.busy;
  const request = macRequest(info, draft);
  const { maxGiB, maxCpus } = macLimits(info);
  const next = (vm?: Host['vms'][number]) => {
    if (vm?.key !== draft.key) onDraft(vm ?? defaults(info));
    editor.current?.scrollIntoView({ block: 'nearest' });
  };
  const slider = (field: 'ramGiB' | 'cpus', label: string, min: number, max: number) => {
    const memory = field === 'ramGiB';
    const value = draft[field] + (memory ? ' GiB' : ' vCPUs');
    return <label className="flex min-w-0 flex-col justify-between gap-1.5">
      <span className="flex justify-between gap-2">{label}<span className="font-medium text-g-ink">{value}</span></span>
      <input type="range" aria-label={label} aria-valuetext={value} data-mac-ram={memory || undefined}
        data-mac-cpus={!memory || undefined} min={min} max={Math.max(draft[field], max)} step={1} value={draft[field]}
        className="h-8 w-full cursor-ew-resize rounded-pill accent-g-accent focus-visible:glass-focus disabled:cursor-default"
        disabled={blocked || max < min} onChange={e => onDraft({ ...draft, [field]: e.target.valueAsNumber })} />
    </label>;
  };
  return <>
    <div ref={editor} className="glass-face @container rounded-card px-5 py-4">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h3 className="me-auto break-words text-[16px] font-medium text-g-ink">
          {!info.installed ? 'Set up Lima' : editing ? 'Resize ' + machineIdentity(editing) : 'New macOS VM'}
        </h3>
        {info.version && !editing && <span>macOS {info.version}</span>}
        <span className="flex items-center gap-1.5"><Cpu className="size-3.5" aria-hidden />{info.usedCpus} of {info.cpus} cores assigned</span>
        <span className="flex items-center gap-1.5"><HardDrive className="size-3.5" aria-hidden />{info.freeDiskGiB} GiB free on disk</span>
      </header>
      {!info.installed ? <div className="mt-4 flex flex-wrap items-center gap-3">
        <p className="min-w-60 flex-1">Install Lima with Homebrew on {hosts[info.host]} to create and manage macOS desktop VMs.</p>
        <button type="button" className="btn btn-primary" data-mac-install disabled={blocked} onClick={() => submit('install')}>
          <Download className="size-3.5" aria-hidden />{pending === 'install' || info.busy ? 'Setting up…' : 'Install Lima'}
        </button>
      </div> : <>
        <Allocation info={info} draft={draft} />
        <div className={cn('grid grid-cols-2 gap-x-6 gap-y-2 border-y border-g-line py-4', !editing && '@min-[500px]:grid-cols-3')}>
          {!editing && <label className="col-span-2 flex min-w-0 flex-col gap-1.5 @min-[500px]:col-span-1">
            VM name
            <input data-mac-name maxLength={24} placeholder="ios-tests" value={draft.name} spellCheck={false}
              className="h-8 w-full rounded-input bg-g-card-2 px-2.5 text-body text-g-ink outline-none focus-visible:glass-focus"
              autoCapitalize="off" autoComplete="off" disabled={blocked} onChange={e => onDraft({ ...draft, name: e.target.value })} />
          </label>}
          {slider('ramGiB', 'VM RAM', 4, maxGiB)}
          {slider('cpus', 'CPU', 2, maxCpus)}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <p className="min-w-52 flex-1 leading-relaxed">{editing ? 'The VM stays stopped after resizing.' :
            'The first download from Apple is ' + download + '. Allow ' + MIN_MAC_DISK + ' GiB of free disk space. The 64 GiB virtual disk grows as you use it.'}</p>
          {editing && <button type="button" className="btn" data-mac-cancel disabled={!!pending} onClick={() => next()}>Cancel</button>}
          <button type="button" className="btn btn-primary h-8" data-mac-submit={editing ? 'resize' : 'create'}
            onClick={() => { if (typeof request !== 'string') submit(request); }} disabled={blocked || typeof request === 'string'}>
            {pending ? <RefreshCw className="size-3.5 motion-safe:animate-spin" aria-hidden /> : !editing && <Plus className="size-3.5" aria-hidden />}
            {pending === 'create' ? 'Creating…' : pending === 'resize' ? 'Saving…' : editing ? 'Save changes' : 'Create VM'}
          </button>
        </div>
        {pending === 'create' ? <p role="status" className="mt-2 text-g-accent">Downloading and preparing macOS can take several minutes.</p> :
          typeof request === 'string' && <p role="status" className={cn('mt-2', (draft.name || info.busy) && 'text-g-warn')}>{request}</p>}
      </>}
    </div>
    {info.installed && <section className="mt-5" aria-label="macOS VMs">
      <h3 className="text-body font-medium text-g-ink">VMs on {info.host === 'local' ? 'this Mac' : 'Mac mini'} · {info.vms.length}</h3>
      {!info.busy && !!info.incomplete?.length && <p role="status" className="my-2 text-g-warn">
        Incomplete installation · {info.incomplete.join(', ')}. Files remain in ~/.bos-macs on the selected Mac. Check those files or choose a different name.
      </p>}
      <p className="my-1.5">Control VMs on the canvas. Desktops open on the selected host without sharing your home folder.</p>
      <details className="mb-3 text-g-muted">
        <summary className="w-fit cursor-pointer rounded-sm py-1 text-g-ink focus-visible:glass-focus">First login</summary>
        <p className="max-w-[72ch] leading-relaxed">Add the VM to the canvas and press Start. The desktop opens on {hosts[info.host]}.
          Use Console on the card to access the guest. Lima stores the initial login password in <code>~/password</code> inside the guest. Change it after you sign in.</p>
      </details>
      {full && <p className="mb-2 text-g-warn">Canvas full. Close a card to add another.</p>}
      <ul className="divide-y divide-g-line border-t border-g-line">
        {info.vms.map(vm => {
          const here = placed.includes(vm.key);
          const Action = here ? LocateFixed : Plus;
          const guest = displayVM(vm, vmNames);
          const detail = vm.ramGiB + ' GiB · ' + vm.cpus + ' vCPUs';
          return <li key={vm.key} data-mac-vm={vm.key} className="glass-row glass-transition flex flex-wrap items-center gap-3 rounded-input px-3 py-2.5 hover:glass-row-hover">
            <Monitor className="size-4" aria-hidden />
            <div className="min-w-28 flex-1">
              <p className="truncate text-body font-medium text-g-ink" title={machineIdentity(guest)}>{guest.name}</p>
              <p>{guest.providerName && guest.providerName + ' · '}{detail}</p>
            </div>
            <span className="flex w-20 items-center gap-2 capitalize"><span className="dot" data-tone={machineTone(vm.state)} />{vm.state}</span>
            <VMEditor vm={{ ...guest, source: info.host === 'local' ? 'mac' : 'mini', detail }}
              disabled={blocked} onResize={() => next(vm)} />
            {vm.state === 'stopped' && <button type="button" data-mac-resize className="btn" aria-label={'Resize ' + machineIdentity(guest)}
              disabled={blocked || vm.key === draft.key} onClick={() => next(vm)}><SlidersHorizontal className="size-3.5" aria-hidden />Resize</button>}
            <button type="button" data-mac-place={here ? 'locate' : 'add'} className="btn"
              aria-label={(here ? 'Locate ' : 'Add ') + guest.name + ' on the canvas'} disabled={!allowed(vm.key)} onClick={() => place(vm.key)}>
              <Action className="size-3.5" aria-hidden />{here ? 'Locate' : 'Add to canvas'}
            </button>
          </li>;
        })}
      </ul>
    </section>}
  </>;
}

function HostPanel({ host, select, resizeKey }: { host: MacHost; select(host: MacHost): void; resizeKey?: string }) {
  const { refresh } = useMachines();
  const [info, setInfo] = useState<MacHostResult>();
  const [reading, setReading] = useState(true);
  const [revision, reload] = useState(0);
  const [draft, setDraft] = useState<Draft>();
  const [pending, setPending] = useState<Pending>(null);
  const [notice, setNotice] = useState<{ ok: boolean; message: string }>();
  const active = useRef(false);
  const saving = useRef(false);
  const requested = useRef(resizeKey);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    if (!pending) return observeMacHost(host, result => {
      setInfo(result);
      setReading(false);
      if (requested.current && result.ok && !result.busy) {
        const vm = result.vms.find(v => v.key === requested.current);
        requested.current = undefined;
        if (vm?.state === 'stopped') setDraft(vm);
        else setNotice({ ok: false, message: 'The selected VM is unavailable or no longer stopped. Check this host before resizing.' });
      }
    });
  }, [host, revision, pending]);

  const submit = async (request: MacSave | 'install') => {
    if (saving.current || reading || !info?.ok || info.busy) return;
    saving.current = true;
    setPending(request === 'install' ? 'install' : request.action);
    setNotice(undefined);
    try {
      const result = request === 'install' ? await founderos.machines.macInstall(host) : await founderos.machines.macSave(request);
      if (!active.current) return;
      if (result.ok) {
        setNotice({ ok: true, message: request === 'install' ? 'Lima installed.' :
          request.action === 'create' ? request.name + ' created. Add it to the canvas to start it.' : 'VM resources updated.' });
        setDraft(undefined);
      } else setNotice({ ok: false, message: result.error });
    } catch {
      if (active.current) setNotice({ ok: false, message: 'Check the host before trying again.' });
    } finally {
      if (active.current) {
        saving.current = false;
        setReading(true);
        setPending(null);
        reload(n => n + 1);
        void refresh();
      }
    }
  };

  return <div data-mac-vms className="pb-5 text-cap text-g-muted tabular-nums">
    <header className="mb-3 flex flex-wrap items-center gap-2">
      <h2 className="text-body font-medium text-g-ink">macOS desktop VMs</h2>
      <span className="me-auto rounded-pill bg-g-well px-2 py-1 text-faint">Experimental</span>
      <div role="group" aria-label="VM host" className="flex rounded-input bg-g-well p-1">
        {(['local', 'mini'] as const).map(id => {
          const Icon = id === 'local' ? Laptop : Server;
          return <button key={id} type="button" data-mac-host={id} aria-pressed={host === id} disabled={!!pending}
            onClick={() => select(id)} className={cn('glass-transition flex items-center gap-1.5 rounded-sm px-3 py-1.5 focus-visible:glass-focus',
              host === id ? 'glass-convex text-g-ink' : 'hover:text-g-ink disabled:opacity-50')}>
            <Icon className="size-3.5" aria-hidden />{hosts[id]}
          </button>;
        })}
      </div>
      <button type="button" data-mac-refresh aria-label="Refresh VM host" title="Refresh VM host" className="btn btn-icon" disabled={reading || !!pending}
        onClick={() => { setReading(true); reload(n => n + 1); }}>
        <RefreshCw className={cn('size-3.5', reading && 'motion-safe:animate-spin')} aria-hidden />
      </button>
    </header>
    {notice && <p role={notice.ok ? 'status' : 'alert'} className={cn('mb-3', notice.ok ? 'text-g-ok' : 'text-g-warn')}>{notice.message}</p>}
    {info?.ok ? <MacVMForm info={info} draft={draft ?? defaults(info)} reading={reading} pending={pending}
      onDraft={d => { setNotice(undefined); setDraft(d); }} submit={submit} /> :
      <p role="status" className="glass-face rounded-card p-5">{reading || !info ? 'Checking ' + hosts[host] + '…' : info.error}</p>}
  </div>;
}

export function MacVMPanel({ initialHost = 'local', resizeKey }: { initialHost?: MacHost; resizeKey?: string }) {
  const [target, select] = useState({ host: initialHost, resizeKey });
  return <HostPanel key={target.host} {...target} select={host => select({ host, resizeKey: undefined })} />;
}
