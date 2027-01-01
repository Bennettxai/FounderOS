import { Dialog } from '@base-ui/react/dialog';
import { ArrowUpRight, CircleCheck, Copy, Monitor, MousePointer2, Puzzle, RefreshCw, Search, SquareTerminal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { BuildPlugin, BuildPluginList } from '../../shared/build-plugins';
import { founderos } from '../api';
import { useMachines } from '../machines/Machines';
import { PresetIcon } from '../terminal/PresetIcon';
import { copyText } from './ChatPanel';
import { connections, matchingPlugins, pluginCommand, type Agent } from './plugin-library';

type Connection = keyof typeof connections;
type Target = Connection | BuildPlugin;
const agents = { claude: 'Claude Code', codex: 'Codex' };
const pageSize = 24;

export function PluginSetup({ target, agent, onShell }: { target: Target; agent: Agent; onShell(): void }) {
  const { full } = useMachines();
  const [note, setNote] = useState('');
  const [address, setAddress] = useState('');
  const id = typeof target === 'string' ? target : target.id;
  const server = typeof target === 'string' ? connections[target] : null;
  const command = pluginCommand(agent, id, address);
  async function copy(open: boolean) {
    if (!command || (open && full)) return;
    try {
      await copyText(command);
      if (open) onShell();
      else setNote('Copied to clipboard');
    } catch { setNote('Select and copy the command manually.'); }
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <PresetIcon id={agent} className="size-4" />
        <span className="text-cap text-g-muted">{agents[agent]} · This Mac</span>
        <Dialog.Close className="ms-auto rounded-full p-1 hover:bg-g-card-2 focus-visible:glass-focus" aria-label="Close setup"><X className="size-4" /></Dialog.Close>
      </div>
      <Dialog.Title className="break-words text-lg font-semibold">{server ? 'Set up ' + server.name : 'Install ' + id.split('@')[0]}</Dialog.Title>
      <Dialog.Description className="leading-relaxed text-g-muted">
        {server ? 'Add this MCP server to your user account. After running the command, ' +
          (agent === 'codex' ? 'run codex mcp login ' + id + ' to sign in.' : 'open Claude Code and select ' + server.name + ' in /mcp to sign in.')
          : 'Review the plugin and its marketplace before installing. Plugins can run code on this Mac.'}
      </Dialog.Description>
      {server && !server.url && <label className="block space-y-1.5">
        <span className="block text-cap text-g-muted">Address of your {server.name}</span>
        <input type="url" data-plugin-address placeholder="https://" autoComplete="off" spellCheck={false}
          value={address} onChange={e => { setAddress(e.currentTarget.value); setNote(''); }}
          className="h-9 w-full rounded-input border border-g-line bg-g-well px-3 text-body text-g-ink outline-none placeholder:text-g-muted focus-visible:glass-focus" />
      </label>}
      <code className="block select-text break-all rounded-input border border-g-line bg-g-well p-3 font-mono text-cap">{command ?? 'Enter the https address to see the command.'}</code>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={!command || full} onClick={() => void copy(true)}><SquareTerminal />Copy &amp; open shell</Button>
        <Button disabled={!command} onClick={() => void copy(false)}><Copy />Copy</Button>
        {server && <Button variant="ghost" onClick={async () => {
          if (!await founderos.openExternal(server.guide).catch(() => false)) setNote('Could not open the setup guide.');
        }}>Guide<ArrowUpRight /></Button>}
      </div>
      <p role="status" className="text-cap text-g-muted">{note || (full ? 'Canvas full. Close a card before opening a new shell.' : 'Paste the command into the shell to review it before running.')}</p>
    </>
  );
}

function DoopArt() {
  return (
    <div aria-hidden="true" className="relative me-6 hidden h-24 w-40 shrink-0 @[550px]:block">
      <div className="absolute start-0 top-4 h-20 w-28 -rotate-12 rounded-xl border border-g-line bg-g-card-2 p-2 shadow-xl">
        <div className="h-full rounded-md bg-gradient-to-tr from-indigo-500/50 to-sky-200/60" />
      </div>
      <div className="absolute end-0 h-20 w-28 rotate-6 rounded-xl border border-g-line bg-g-layer-2 p-2 shadow-xl">
        <div className="mb-2 h-2 w-10 rounded-full bg-g-muted/70" />
        <div className="flex h-11 items-center justify-center rounded-sm border border-sky-400 bg-sky-400/10 text-2xl tracking-tight">
          Aa <MousePointer2 className="absolute -end-2 bottom-0 size-6 fill-sky-500 stroke-white" />
        </div>
      </div>
    </div>
  );
}

export function BuildPlugins({ onShell }: { onShell(): void }) {
  const [agent, setAgent] = useState<Agent>('claude');
  const [list, setList] = useState<BuildPluginList | null>(null);
  const [query, setQuery] = useState('');
  const [installed, setInstalled] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const [target, setTarget] = useState<Target | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    founderos.buildPlugins().then(result => { if (live) setList(result); }, () => {
      if (live) setList({ plugins: [], unavailable: ['claude', 'codex'] });
    });
    return () => { live = false; };
  }, [revision]);

  const plugins = matchingPlugins(list?.plugins ?? [], agent, query, installed);
  const ids = installed ? [] : (Object.keys(connections) as Connection[]).filter(id => {
    const c = connections[id];
    const text = [c.name, c.description, c.url ?? c.guide, 'MCP'].join(' ').toLowerCase();
    return query.toLowerCase().trim().split(/\s+/).every(word => text.includes(word));
  });
  const others = ids.filter(id => id !== 'doop');
  const installedCount = list?.plugins.filter(p => p.agent === agent && p.installed).length;
  const selected = 'glass-convex glass-current text-g-ink';
  return (
    <div className="@container space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex h-9 min-w-40 flex-1 items-center gap-2 rounded-input border border-g-line bg-g-well px-3 text-g-muted focus-within:glass-focus">
          <Search className="size-4 shrink-0" />
          <input type="search" data-plugin-search aria-label="Search plugins" placeholder="Search plugins…" spellCheck={false}
            value={query} onChange={e => { setQuery(e.currentTarget.value); setLimit(pageSize); }}
            className="min-w-0 flex-1 bg-transparent text-body text-g-ink outline-none placeholder:text-g-muted" />
        </label>
        <div role="group" aria-label="Agent" className="flex rounded-pill bg-g-well p-1">
          {(['claude', 'codex'] as const).map(a => <Button key={a} variant="ghost" size="compact"
            data-plugin-agent={a} aria-pressed={a === agent} className={a === agent ? selected : 'text-g-muted'}
            onClick={() => { setAgent(a); setLimit(pageSize); }}><PresetIcon id={a} />{agents[a]}</Button>)}
        </div>
        <Button size="icon" variant="ghost" aria-label="Refresh plugins" title="Refresh plugins" disabled={!list}
          onClick={() => { setList(null); setRevision(r => r + 1); }}><RefreshCw /></Button>
      </div>
      <div className="flex flex-wrap items-center gap-1 text-cap text-g-muted">
        <Button variant="ghost" size="compact" aria-pressed={!installed} className={!installed ? selected : ''}
          onClick={() => { setInstalled(false); setLimit(pageSize); }}>Discover</Button>
        <Button variant="ghost" size="compact" data-plugin-installed aria-pressed={installed} className={installed ? selected : ''}
          onClick={() => { setInstalled(true); setLimit(pageSize); }}>Installed {installedCount}</Button>
        <span className="ms-auto flex items-center gap-1.5"><Monitor className="size-3.5" />This Mac</span>
      </div>
      {ids.includes('doop') && (
        <div data-connection="doop" className="flex items-center gap-5 rounded-nested border border-g-line bg-gradient-to-r from-g-card-2 to-sky-400/10 p-5">
          <div className="flex-1">
            <h3 className="flex items-center gap-2 text-xl font-semibold"><connections.doop.icon className="size-5" />Doop<span className="text-cap font-normal text-g-muted">doop.design</span></h3>
            <p className="my-3 max-w-md text-body leading-relaxed text-g-muted">{connections.doop.description}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" data-doop-setup onClick={() => setTarget('doop')}>Set up Doop</Button>
              <Button variant="secondary" onClick={async () => {
                setError(await founderos.openExternal('https://doop.design').catch(() => false) ? '' : 'Could not open doop.design.');
              }}>Open Doop<ArrowUpRight /></Button>
            </div>
            {error && <p role="alert" className="mt-2 text-cap text-g-warn">{error}</p>}
          </div>
          <DoopArt />
        </div>
      )}
      {others.length > 0 && <section>
        <h3 className="eyebrow mb-2">MCP connections</h3>
        <div className="grid gap-2 @[450px]:grid-cols-2 @[750px]:grid-cols-3">
          {others.map(id => {
            const { icon: Icon, name, description } = connections[id];
            return <button key={id} type="button" data-connection={id} aria-label={'Set up ' + name} onClick={() => setTarget(id)}
              className="glass-row glass-transition flex items-start gap-3 rounded-nested border border-g-line bg-g-card-2 p-3 text-start hover:glass-row-hover focus-visible:glass-focus">
              <Icon className="mt-0.5 size-4 shrink-0" />
              <span className="flex-1 text-body font-medium">{name}
                <span className="mt-1 block text-cap font-normal leading-relaxed text-g-muted">{description}</span></span>
              <ArrowUpRight className="size-3.5 text-g-muted" />
            </button>;
          })}
        </div>
      </section>}
      {!list ? <p role="status" className="text-body text-g-muted">Reading plugins…</p> : list.unavailable.includes(agent) ?
        <p role="status" className="text-body text-g-muted">No local catalog found for {agents[agent]}. Open the agent on this Mac, then refresh.</p> :
        plugins.length > 0 ? <section>
          <h3 className="eyebrow mb-2">{installed ? 'Installed' : 'Local marketplaces'} · {plugins.length}</h3>
          <div className="divide-y divide-g-line rounded-nested border border-g-line bg-g-card">
            {plugins.slice(0, limit).map(p => <div key={p.id} data-plugin-id={p.id} className="flex items-center gap-3 px-4 py-3">
              <Puzzle className="size-4 shrink-0 text-g-muted" />
              <div className="min-w-0 flex-1 break-words text-body">
                <span className="font-medium">{p.name}</span> <span className="ms-1 text-cap text-g-muted">{p.id.split('@')[1]}</span>
                {p.description && <p className="mt-0.5 text-cap text-g-muted">{p.description}</p>}
              </div>
              {p.installed
                ? <span className="flex items-center gap-1.5 text-cap text-g-muted">
                    {p.enabled !== false && <CircleCheck className="size-3.5 text-g-ok" />}{p.enabled === false ? 'Disabled' : 'Installed'}
                  </span>
                : <Button size="compact" aria-label={'Set up ' + p.id} onClick={() => setTarget(p)}>Set up</Button>}
            </div>)}
          </div>
          {plugins.length > limit && <Button className="mt-2" variant="ghost" onClick={() => setLimit(limit + pageSize)}>Show more plugins</Button>}
        </section> : !ids.length && <p role="status" className="text-body text-g-muted">
          {query ? 'No matching plugins.' : 'No plugins installed for ' + agents[agent] + '.'}
        </p>}
      <Dialog.Root open={target !== null} onOpenChange={open => { if (!open) setTarget(null); }}>
        {target && <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-[96] bg-black/35 backdrop-blur-sm" />
          <Dialog.Popup data-plugin-setup={typeof target === 'string' ? target : target.id}
            className="glass-float fixed start-1/2 top-1/2 z-[97] max-h-[90vh] w-[min(480px,90vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 overflow-y-auto rounded-nested p-5 text-body text-g-ink outline-none [--gl-float-face:var(--gl-solid)]">
            <PluginSetup target={target} agent={agent} onShell={onShell} />
          </Dialog.Popup>
        </Dialog.Portal>}
      </Dialog.Root>
    </div>
  );
}
