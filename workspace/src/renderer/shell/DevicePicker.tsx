import { Check, ChevronsUpDown, Laptop, Monitor, RotateCw, Server } from 'lucide-react';
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { DeviceHost } from '../../shared/workspace-data';
import type { Devices } from '../space/use-sessions';

function Icon({ name, local }: DeviceHost) {
  const Kind = /mini|studio/i.test(name) ? Server : local || /book|laptop/i.test(name) ? Laptop : Monitor;
  return <Kind className="size-4 shrink-0" />;
}

const here = { id: '', name: 'This Mac', online: true, local: true };

export function DevicePicker({ devices, onSelect }: { devices: Devices; onSelect(id: string | null): void }) {
  const { hosts, selected, error, reading, store } = devices;
  const local = hosts.find(h => h.local) ?? here;
  const current = selected ?? local;
  const others = hosts.filter(h => !h.local);
  if (selected && !others.some(d => d.id === selected.id)) others.push(selected);
  const refresh = () => void store.read('manual');
  return (
    <div className="mt-5 border-t border-g-line pt-3">
      <div className="eyebrow px-2.5 pb-1.5">Devices</div>
      <Popover onOpenChange={open => { if (open) void store.read('focus'); }}>
        <PopoverTrigger render={<button type="button" data-device-switch aria-label={`Switch device, ${current.name}`}
          title={`Switch device for Build and Terminal · ${current.name}`}
          className="glass-convex glass-transition flex w-full flex-col gap-1 rounded-input px-2.5 py-2 text-start text-g-ink outline-none hover:glass-hl focus-visible:glass-focus" />}>
          <span className="flex items-center gap-1.5 text-faint text-g-muted">
            <Icon {...current} />
            <span className="dot ms-0.5" data-tone={current.online ? 'ok' : 'err'} />
            <span>{current.local ? 'This Mac' : current.online ? 'Remote' : 'Offline'}</span>
            <ChevronsUpDown className="ms-auto size-3.5 shrink-0" />
          </span>
          <span className="block break-words text-cap font-medium">{current.id ? current.name : 'Local device'}</span>
        </PopoverTrigger>
        <PopoverContent side="right" align="start" className="w-[272px] p-2 [--gl-float-face:var(--gl-solid)]" data-device-menu>
          <div className="flex items-center justify-between ps-2 pe-1">
            <PopoverTitle className="text-body">Build and Terminal</PopoverTitle>
            <button type="button" aria-label="Refresh devices" title="Refresh devices" onClick={refresh} disabled={reading}
              className="glass-row grid size-7 place-items-center rounded-input outline-none hover:glass-row-hover focus-visible:glass-focus">
              <RotateCw className={cn('size-3.5 text-g-muted', reading && 'motion-safe:animate-spin')} />
            </button>
          </div>
          <div className="mt-1 max-h-[50vh] overflow-auto">
            {[local, ...others].map(device => {
              const active = current.id === device.id;
              return (
                <PopoverClose key={device.id} data-device-choice={device.local ? 'local' : device.id} disabled={!device.online}
                  aria-pressed={active} title={device.name} onClick={() => onSelect(device.local ? null : device.id)}
                  className={cn('glass-row glass-transition flex w-full items-center gap-2.5 rounded-input p-2 text-start outline-none hover:glass-row-hover focus-visible:glass-focus disabled:opacity-50', active && 'bg-g-card-2')}>
                  <Icon {...device} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body">{device.name}</span>
                    <span className="flex items-center gap-1.5 text-cap text-g-muted">
                      <span className="dot" data-tone={device.online ? 'ok' : 'err'} />
                      {device.local ? 'This Mac' : device.online ? 'Online' : 'Offline'}
                    </span>
                  </span>
                  {active && <Check className="size-4 text-g-accent" />}
                </PopoverClose>
              );
            })}
          </div>
          <p className="mt-1 border-t border-g-line px-2 pt-2 pb-1 text-cap text-g-muted">
            {error ?? 'Sign into Paradev on your Mac Studio or another device, then refresh this list.'}
          </p>
        </PopoverContent>
      </Popover>
    </div>
  );
}
