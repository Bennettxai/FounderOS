import { useEffect, useState } from 'react';
import { Activity, Box, ExternalLink, Eye, EyeOff, Monitor, RotateCw, SquareTerminal, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { MACHINE_LABELS } from '../../shared/machines';
import { founderos } from '../api';
import { TerminalBody } from '../space/tiles/TerminalBody';
import { machineForCard, machineTone, sameAccount } from './choices';
import { LiveFeed, liveKey } from './LiveMachines';
import { useMachines } from './Machines';
import { IdleStatus, MachinePower } from './MachinePower';
import { VMEditor } from './VMEditor';

const button = 'btn focus-visible:glass-focus [&_svg]:size-3.5';

export function MachineBody({ machineKey, active, focused }: { machineKey: string; active: boolean; focused: boolean }) {
  const { byKey, reading, inventory, refresh, account, active: visible, consoles, setConsole } = useMachines();
  const connection = consoles.get(machineKey);
  const connected = connection?.machine.key === machineKey && sameAccount(connection.machine, connection.account, account);
  const m = machineForCard(byKey.get(machineKey), connected ? connection.machine : undefined, inventory);
  const [watch, setWatch] = useState<string>();
  const id = liveKey(m, inventory, account);
  const watching = !!id && watch === id;
  const toggle = () => setWatch(watching ? undefined : id);
  useEffect(() => { if (!watching) setWatch(undefined); }, [id, watching]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
  }, [m?.state, m?.console, connected]);

  if (!m) return <div role="status" className="flex h-full flex-col items-center justify-center gap-3 text-cap text-g-muted">
    {reading || !inventory ? 'Checking machine…' : 'Machine unavailable. Check the provider or signed-in account.'}
    <button className={button} disabled={reading} onClick={() => void refresh()}><RotateCw /> Refresh</button>
  </div>;

  const vm = m.kind === 'vm';
  const Icon = vm ? Monitor : Box;
  const open = async () => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const result = await founderos.machines.act({ key: machineKey, action: 'open' });
      if (!result.ok) setError(result.error);
    } catch { setError('Request could not be confirmed. Refresh before trying again.'); }
    finally {
      await refresh();
      setPending(false);
    }
  };
  const consoleOpen = connected && m.console;
  return (
    <div className="flex h-full flex-col border-t border-g-line text-cap" data-machine-kind={m.kind} data-state={m.state}>
      <div className="flex h-9 shrink-0 items-center gap-2 px-3.5 text-g-muted">
        <span className="truncate">{MACHINE_LABELS[m.source]} · {vm ? 'Virtual machine' : 'Sandbox'}</span>
        <IdleStatus idle={m.idle} />
        <span className="ms-auto flex items-center gap-1.5 text-g-ink capitalize" role="status">
          <span className="dot" data-tone={machineTone(m.state)} />{m.state}
        </span>
        {vm && byKey.has(machineKey) && <VMEditor vm={m} compact />}
        <button type="button" title="Refresh status" aria-label="Refresh status" disabled={reading || !!pending}
          onClick={() => { setError(''); void refresh(); }} className="glass-row grid size-6 shrink-0 place-items-center rounded-input hover:glass-row-hover focus-visible:glass-focus">
          <RotateCw className={cn('size-3.5', reading && 'motion-safe:animate-spin')} />
        </button>
      </div>
      {consoleOpen && (
        <div className="min-h-0 flex-1" hidden={watching}>
          <TerminalBody active={active && !watching} focused={focused} session={{
            paneId: 'machine/' + machineKey, machineKey, title: m.name, preset: 'shell', cwd: 'home', state: m.state,
          }} />
        </div>
      )}
      {watching ? active && visible ? <LiveFeed machine={m} key={id} /> : <div className="flex-1" /> : !consoleOpen && (
        <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-hidden bg-black/15">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle,rgba(170,199,225,0.14)_0.8px,transparent_1px)] bg-[size:15px_15px] [mask-image:radial-gradient(ellipse,black,transparent_74%)]" />
          <div className="glass-convex relative grid size-14 max-h-[46%] place-items-center rounded-[16px] text-g-ink">
            <Icon className="size-7 max-h-[72%] stroke-[1.4]" />
            <span className="dot absolute end-1 bottom-1" data-tone={machineTone(m.state)} />
          </div>
          <span className="relative max-w-[95%] truncate font-medium text-g-ink">{m.detail || m.name}</span>
        </div>
      )}
      {error && <p className="px-3 pt-2 text-g-warn" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-g-line p-2.5">
        {id && vm && <>
          <button type="button" data-preview-toggle className={button} aria-pressed={watching} onClick={toggle}>
            {watching ? <><EyeOff /> Hide</> : <><Eye /> Preview</>}
          </button>
          <button type="button" data-machine-action="open" disabled={!!pending} className={button} onClick={() => void open()}>
            <ExternalLink /> Open desktop
          </button>
        </>}
        {id && !vm && <button type="button" data-machine-live className={button} aria-pressed={watching} onClick={toggle}>
          {watching ? <><EyeOff /> Hide live</> : <><Activity /> Live</>}
        </button>}
        {m.console && <button type="button" data-machine-console className={button} aria-pressed={connected && !watching}
          onClick={() => {
            setWatch(undefined);
            if (!connected) setConsole(machineKey, { machine: m, account });
            else if (!watching) setConsole(machineKey);
          }}>{connected && !watching ? <><X /> Disconnect</> : <><SquareTerminal /> Console</>}</button>}
        <span className="flex-1" />
        <MachinePower machine={m} key={m.key + m.state} />
        {pending && <span role="status" className="text-g-muted">Working…</span>}
        {!m.powers.length && <span className="text-g-muted">{m.state === 'error' ? 'Check this machine in ' + MACHINE_LABELS[m.source] : 'Waiting for provider'}</span>}
      </div>
    </div>
  );
}
