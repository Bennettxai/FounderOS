import { Dialog } from '@base-ui/react/dialog';
import { Pencil, SlidersHorizontal } from 'lucide-react';
import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { MACHINE_LABELS } from '../../shared/machines';
import { useMachines } from './Machines';
import { machineIdentity, saveVMName, vmDisplayName, type DisplayMachine } from './vm-names';

type VM = Pick<DisplayMachine, 'key' | 'name' | 'providerName' | 'source' | 'state' | 'detail'>;
const button = 'glass-row inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-input px-2 text-cap text-g-muted hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-50';

export function VMEditor({ vm, compact, onResize, disabled }: {
  vm: VM; compact?: boolean; onResize?(): void; disabled?: boolean;
}) {
  const { openMacs, setVMNames } = useMachines();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(vm.name);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const original = vm.providerName ?? vm.name;
  const changed = value.trim() !== vm.name;
  const valid = value.trim() === original || vmDisplayName.safeParse(value).success;
  const host = vm.source === 'mac' ? 'local' : vm.source === 'mini' ? 'mini' : null;
  const label = 'Edit ' + machineIdentity(vm);
  function save(resize: boolean) {
    if (disabled || !valid) return;
    if (changed) {
      try { setVMNames(saveVMName(vm, value)); }
      catch { setFailed(true); return; }
    }
    setOpen(false);
    if (resize && host && vm.state === 'stopped') {
      if (onResize) onResize();
      else openMacs(host, vm.key);
    }
  }
  return <Dialog.Root open={open} onOpenChange={next => {
    if (next) { setValue(vm.name); setFailed(false); }
    setOpen(next);
  }}>
    <Dialog.Trigger data-machine-edit={vm.key} title={label} aria-label={label}
      disabled={disabled} className={cn(button, compact && 'size-7 px-0')}>
      <Pencil aria-hidden className="size-3.5" />{!compact && 'Edit'}
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-[90] bg-black/45 backdrop-blur-sm" />
      <Dialog.Popup data-vm-editor initialFocus={input}
        className="glass-float fixed start-1/2 top-1/2 z-[91] max-h-[90vh] w-[min(400px,94vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-card p-5 text-cap text-g-muted outline-none [--gl-float-face:var(--gl-solid)]">
        <Dialog.Title className="text-[16px] font-medium text-g-ink">Edit VM</Dialog.Title>
        <Dialog.Description className="mt-1 break-words">{MACHINE_LABELS[vm.source]} · {original}</Dialog.Description>
        <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); save(false); }}>
          <label className="block text-g-ink">Display name
            <input ref={input} data-vm-name value={value} maxLength={64} autoComplete="off" spellCheck={false}
              aria-invalid={!valid} onFocus={e => e.target.select()} onChange={e => { setValue(e.target.value); setFailed(false); }}
              className="mt-1.5 h-9 w-full rounded-input bg-g-card-2 px-2.5 text-body outline-none focus-visible:glass-focus" />
          </label>
          <p>Shown in FounderOS on this Mac. The provider name stays the same.</p>
          {vm.providerName && <button type="button" data-vm-reset className={cn(button, 'px-0 text-g-accent')}
            onClick={() => { setValue(original); setFailed(false); }}>Use provider name</button>}
          {!valid && <p role="alert" className="text-g-warn">Use a public name of 1 to 64 characters without paths, emails or secrets.</p>}
          <div className="space-y-1 border-y border-g-line py-3">
            {vm.detail && <p className="text-g-ink">{vm.detail}</p>}
            {host ? vm.state === 'stopped' ?
              <button type="button" data-vm-resize disabled={!valid || disabled} onClick={() => save(true)} className={cn(button, 'px-0 text-g-accent')}>
                <SlidersHorizontal aria-hidden className="size-3.5" />{changed ? 'Save name and edit RAM and CPU' : 'Edit RAM and CPU'}
              </button> : <p>Stop this VM before editing RAM and CPU.</p> :
              <p>FounderOS can’t resize {MACHINE_LABELS[vm.source]} VMs.</p>}
          </div>
          {failed && <p role="alert" className="text-g-warn">Could not save this name on this Mac. Try again.</p>}
          <div className="flex justify-end gap-2">
            <Dialog.Close type="button" data-vm-cancel className={button}>Cancel</Dialog.Close>
            <button type="submit" data-vm-save disabled={!changed || !valid || disabled}
              className="h-7 rounded-pill bg-g-ink px-3 font-medium text-g-ink-inverse focus-visible:glass-focus disabled:opacity-50">Save name</button>
          </div>
        </form>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}
