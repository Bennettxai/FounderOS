import { Pause, Play, Power } from 'lucide-react';
import { useState } from 'react';
import type { Machine } from '../../shared/machines';
import { founderos } from '../api';
import { useMachines } from './Machines';
import { machineIdentity } from './vm-names';

const controls = { start: [Play, 'Start'], resume: [Play, 'Resume'], stop: [Power, 'Stop'], pause: [Pause, 'Pause'] } as const;
const button = 'btn focus-visible:glass-focus [&_svg]:size-3.5';

export function IdleStatus({ idle }: Pick<Machine, 'idle'>) {
  if (idle === undefined) return null;
  const labels = { checking:'Checking idle time', unknown:'Idle unverified', protected:'Auto-stop excluded',
    busy:'Active', stopping:'Stopping…', failed:'Stop unconfirmed' };
  return <span data-machine-idle={idle} className={idle === 'failed' ? 'text-g-warn' : 'text-g-muted'}>
    {typeof idle === 'number' ? idle + ' of 30 min idle' : labels[idle]}
  </span>;
}

export function MachinePower({ machine }: { machine: Machine }) {
  const { refresh, refreshBilling } = useMachines();
  const [ask, setAsk] = useState<Machine['powers'][number]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const { key, powers, source } = machine;
  const name = machineIdentity(machine);
  async function run() {
    if (!ask || pending || !powers.includes(ask)) return;
    setPending(true);
    setAsk(undefined);
    try {
      const result = await founderos.machines.act({ key, action: ask });
      if (!result.ok) setError(result.error);
      else if (source === 'miosa') void refreshBilling();
    } catch { setError('Request could not be confirmed. Refresh before trying again.'); }
    finally { await refresh(); setPending(false); }
  }
  if (pending) return <span role="status" className="text-g-muted">Working…</span>;
  if (ask && powers.includes(ask)) return (
    <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2"
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setAsk(undefined); } }}>
      <span className="min-w-24 flex-1 break-words text-g-muted">
        {controls[ask][1]} {name}? {ask === 'stop' ? 'Running work may close.' :
          ask === 'pause' ? 'All work will pause.' : source === 'miosa' ? 'Compute charges may apply.' : ''}
      </span>
      <button type="button" data-machine-confirm className={button + ' btn-primary'} onClick={() => void run()}>{controls[ask][1]}</button>
      <button type="button" data-machine-cancel autoFocus className={button} onClick={() => setAsk(undefined)}>Cancel</button>
    </div>
  );
  return <>
    {powers.map(action => {
      const [Icon, label] = controls[action];
      return <button type="button" key={action} aria-label={label + ' ' + name} data-machine-action={action}
        className={button} onClick={() => { setError(''); setAsk(action); }}><Icon aria-hidden />{label}</button>;
    })}
    {error && <span className="basis-full text-g-warn" role="alert">{error}</span>}
  </>;
}
