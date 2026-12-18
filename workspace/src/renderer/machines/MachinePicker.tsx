import { useState, type DragEvent } from 'react';
import { ArrowLeft, Box, Check, GripVertical, Monitor, Plus, RotateCw, Search } from 'lucide-react';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { MACHINE_LABELS, MachineCreateSchema, type Machine, type MachineCreate } from '../../shared/machines';
import { founderos } from '../api';
import { creationBlocked, MACHINE_DRAG, machineRows, machineTone } from './choices';
import { useMachines } from './Machines';
import { VMEditor } from './VMEditor';
import { machineIdentity } from './vm-names';

const row = 'glass-row glass-transition flex w-full items-center gap-2 rounded-input px-2 py-2 text-start text-cap text-g-muted outline-none hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-50';
const input = 'w-full rounded-input bg-g-card-2 px-2.5 py-2 text-body text-g-ink outline-none focus-visible:glass-focus';
const kindLabel = { vm: 'VM', sandbox: 'sandbox' };

function CreateForm({ kind, account, cancel }: { kind: Machine['kind']; account: string; cancel(): void }) {
  const { place, refresh, full, inventory } = useMachines();
  const blocked = creationBlocked(account, inventory?.ok ? inventory.account : null, full);
  const [name, setName] = useState('');
  const [size, setSize] = useState<MachineCreate['size']>('small');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const request = MachineCreateSchema.safeParse({ kind, account, name, size });
  const submit = async () => {
    if (!request.success || blocked || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await founderos.machines.create(request.data);
      if (result.ok) place(result.key);
      else setError(result.error);
    } catch { setError('Check MIOSA before trying again.'); }
    finally { setSaving(false); void refresh(); }
  };

  return (
    <form className="space-y-3 px-2 pt-1 pb-2 text-cap" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <button type="button" onClick={cancel} disabled={saving} className="inline-flex items-center gap-1 text-g-muted hover:text-g-ink">
        <ArrowLeft className="size-3.5" /> Back
      </button>
      <PopoverTitle>New MIOSA {kindLabel[kind]}</PopoverTitle>
      <label className="block space-y-1">
        <span>Name</span>
        <input data-machine-name className={input} placeholder="site-preview" maxLength={48} value={name} disabled={saving}
          onChange={e => setName(e.target.value)} autoComplete="off" spellCheck={false} />
        {name && !request.success && <span className="block text-g-warn">Choose a short, public name starting with a lowercase letter. Use letters, digits and single hyphens.</span>}
      </label>
      <label className="block space-y-1">
        <span>Size</span>
        <select className={input} value={size} disabled={saving} onChange={e => setSize(e.target.value as MachineCreate['size'])}>
          <option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option>
        </select>
      </label>
      <p className="text-g-muted">Uses your current MIOSA account and its default lifetime. Compute and storage may cost money. No environment is imported.</p>
      {(blocked || error) && <p role="alert" className="text-g-warn">{blocked || error}</p>}
      <button type="submit" data-machine-create className="btn btn-primary w-full" disabled={!request.success || !!blocked || saving}>
        {saving ? 'Creating…' : 'Create and add to canvas'}
      </button>
    </form>
  );
}

function Choices({ kind, build }: { kind: Machine['kind']; build: boolean }) {
  const { rows, place, placed, allowed, full, reading, refresh, inventory, drag, openMacs } = useMachines();
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState<string | null>(null);
  const account = inventory?.ok && inventory.account;
  const offline = inventory?.ok ? inventory.offline.filter(source =>
    source === 'miosa' || (kind === 'vm' ? source !== 'docker' : source === 'docker')) : [];
  const matches = machineRows(rows, kind, query);
  if (creating) return <CreateForm kind={kind} account={creating} cancel={() => setCreating(null)} />;

  function start(e: DragEvent, key: string) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(MACHINE_DRAG, key);
    drag(key);
  }

  return <>
    <div className="flex items-center justify-between ps-2">
      <PopoverTitle>{kind === 'vm' ? 'Virtual machines' : 'Sandboxes'}</PopoverTitle>
      <button type="button" aria-label="Refresh machines" title="Refresh machines" onClick={() => void refresh()}
        className={cn(row, 'size-7 p-1.5')} disabled={reading}>
        <RotateCw className={cn('size-4', reading && 'motion-safe:animate-spin')} />
      </button>
    </div>
    <p className="px-2 pt-1 pb-2 text-cap text-g-muted">
      {full ? 'Canvas full. Close a card to add another.' : build ? 'Click to add or drag onto the canvas.' : 'Choose one to open on the Build canvas.'}
    </p>
    <label className="mb-1.5 flex items-center gap-2 rounded-input bg-g-card-2 px-2.5 py-2 text-g-muted focus-within:glass-focus">
      <Search className="size-3.5" />
      <input className="min-w-0 flex-1 bg-transparent text-cap text-g-ink outline-none" placeholder="Search by name, provider or state"
        type="search" aria-label="Find a machine" value={query} onChange={e => setQuery(e.target.value)} />
    </label>
    <div className="min-h-0 overflow-y-auto">
      {matches.map(m => {
        const here = placed.includes(m.key);
        return <div key={m.key} className="flex items-center gap-1">
          <button type="button" data-machine-choice={kind} disabled={!allowed(m.key)}
            draggable={build && allowed(m.key)} onDragStart={e => start(e, m.key)} onDragEnd={() => drag(null)}
            title={(here ? 'Locate ' : 'Add ') + machineIdentity(m) + ' on the canvas'} onClick={() => place(m.key)}
            className={cn(row, 'min-w-0 flex-1', build && 'cursor-grab active:cursor-grabbing')}>
            {build && <GripVertical className="size-3.5 shrink-0 text-g-dim" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium text-g-ink">{m.name}</span>
              <span className="mt-0.5 flex items-center gap-1.5"><span className="dot" data-tone={machineTone(m.state)} />
                <span className="capitalize">{m.state}</span> · {MACHINE_LABELS[m.source]}</span>
            </span>
            {here ? <Check className="size-4 text-g-accent" aria-label="On canvas" /> : <Plus className="size-4" />}
          </button>
          {kind === 'vm' && <VMEditor vm={m} compact />}
        </div>;
      })}
      {!matches.length && <p className="p-3 text-center text-cap text-g-muted" role="status">
        {reading || !inventory ? 'Looking for machines…' : !inventory.ok ? inventory.error : query ? 'No matches.' :
          kind === 'vm' ? 'No VMs found in MIOSA, Lima or Colima.' : 'No sandboxes found in MIOSA or local Docker.'}
      </p>}
    </div>
    <div className="mt-1 border-t border-g-line pt-1">
      {!!offline.length && <p className="px-2 py-1 text-cap text-g-warn">{offline.map(s => MACHINE_LABELS[s]).join(', ')} unavailable</p>}
      {kind === 'vm' && <button type="button" className={cn(row, 'text-g-ink')} data-open-macs onClick={() => openMacs()}>
        <Monitor className="size-4" /> Create or resize a Mac VM
      </button>}
      {account ? <button type="button" className={cn(row, 'text-g-ink')} disabled={full} data-machine-new onClick={() => setCreating(account)}>
        <Plus className="size-4" /> Create MIOSA {kindLabel[kind]}
      </button> : inventory && <p className="p-2 text-cap text-g-muted">Sign in with the MIOSA CLI to create a {kindLabel[kind]}.</p>}
    </div>
  </>;
}

export function MachinePicker({ build }: { build: boolean }) {
  const { menu, setMenu, dragging, placed, byKey, place } = useMachines();
  return <div data-machine-nav className="mt-1 flex min-h-0 flex-col gap-0.5">
    {(['sandbox','vm'] as const).map(kind => {
      const Icon = kind === 'vm' ? Monitor : Box;
      const label = kind === 'vm' ? 'VMs' : 'Sandboxes';
      return <Popover key={kind} open={menu === kind} onOpenChange={open => setMenu(open ? kind : null)} modal={false}>
        <PopoverTrigger render={<button type="button" data-machine-picker={kind} aria-label={label} title={label}
          className={cn(row, 'h-8 shrink-0 px-2.5 aria-expanded:bg-g-card-2 aria-expanded:text-g-ink')} />}>
          <Icon className="size-4 shrink-0" />
          <span className="flex-1 truncate">{label}</span>
          <Plus className="size-3.5 shrink-0" />
        </PopoverTrigger>
        <PopoverContent side="right" align="start" data-machine-menu={kind}
          className={cn('flex max-h-[min(68vh,520px)] w-[324px] flex-col p-2 [--gl-float-face:var(--gl-solid)]',
            dragging && 'pointer-events-none opacity-0')}>
          <Choices kind={kind} build={build} />
        </PopoverContent>
      </Popover>;
    })}
    {placed.length > 0 && <div data-machine-links className="min-h-0 overflow-y-auto">
      {placed.map(key => {
        const m = byKey.get(key);
        return m && <button type="button" key={key} title={'Locate ' + machineIdentity(m) + ' on the canvas'} onClick={() => place(key)}
          className={cn(row, 'h-7 px-3')}>
          <span className="dot" data-tone={machineTone(m.state)} /><span className="truncate">{m.name}</span>
        </button>;
      })}
    </div>}
  </div>;
}
