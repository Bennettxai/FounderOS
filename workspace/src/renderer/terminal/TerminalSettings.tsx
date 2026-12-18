import { Dialog } from '@base-ui/react/dialog';
import { ArrowLeft, ExternalLink, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { AppConfig, ParadevSettingsSection } from '../../shared/channels';
import { founderos, isMac } from '../api';
import { UsagePanel } from '../shell/UsageCenter';
import type { Devices } from '../space/use-sessions';
import { control, SettingsControls, type SettingsPage } from './SettingsControls';
import { sections, settingsArea, settingsAreasFor, settingsDestination, settingsFor, type SettingsView } from './settings-sections';
import { useWorkspaces } from './workspace-list';

function OpenParadev({ section }: { section: ParadevSettingsSection }) {
  const [failed, setFailed] = useState(false);
  const { label, detail, icon: Icon } = sections[section];
  return (
    <div className="rounded-nested border border-g-line px-5 py-4">
      <div className="flex flex-wrap items-center gap-4">
        <Icon className="size-5 text-g-muted" />
        <div className="min-w-52 flex-1">
          <h3 className="text-body font-medium">Paradev · {label}</h3>
          <p className="mt-1 text-body text-g-muted">{detail}</p>
        </div>
        <button type="button" data-paradev-settings={section} className={cn(control, 'glass-convex text-g-ink')}
          onClick={async () => setFailed(!(await founderos.openParadevSettings(section).catch(() => false)))}>
          Open in Paradev<ExternalLink className="size-3.5" />
        </button>
      </div>
      {failed && <p role="alert" className="mt-3 text-body text-g-warn">Could not open Paradev. Check that the desktop app is installed and try again.</p>}
    </div>
  );
}

export function SettingsScreen(props: SettingsPage & { query: string; onQuery(query: string): void }) {
  const { page, query, onQuery, devices, onSelect } = props;
  const active = page === 'machine' ? 'usage' : page;
  const area = settingsArea(page);
  const areas = settingsAreasFor(query);
  const groups = settingsFor(query, area);
  const choose = (id: SettingsView) => onSelect(settingsDestination(id, query));
  const current = useRef<HTMLButtonElement>(null);
  const [docsFailed, setDocsFailed] = useState(false);
  useEffect(() => { current.current?.scrollIntoView({ block: 'nearest' }); }, [active, query]);

  return (
    <>
      <aside className="flex w-60 shrink-0 flex-col border-r border-g-line bg-g-card-2">
        <div className="px-3 pb-4">
          <Dialog.Close data-settings-close className={cn(control, 'mb-1')}><ArrowLeft className="size-4" />Back</Dialog.Close>
          <Dialog.Title className="mb-4 px-2.5 text-[19px] font-semibold tracking-tight">FounderOS Settings</Dialog.Title>
          <div className="relative flex items-center rounded-input border border-g-line bg-g-well focus-within:glass-focus">
            <Search className="pointer-events-none absolute start-2.5 size-4 text-g-muted" />
            <input data-settings-search aria-label="Search settings" placeholder="Search settings…" spellCheck={false}
              className="h-8 w-full px-8 text-body outline-none placeholder:text-g-muted"
              value={query} onChange={e => onQuery(e.currentTarget.value)} onKeyDown={e => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing || !query.trim()) return;
                const first = areas[0] ?? groups[0]?.[1][0];
                if (first) choose(first);
              }} />
            {query && <button type="button" className={cn(control, 'absolute end-0')} aria-label="Clear search"
              onClick={() => onQuery('')}><X className="size-3.5" /></button>}
          </div>
        </div>
        {areas.length > 0 && <nav aria-label="Settings areas" className="grid grid-cols-2 gap-1 px-3 pb-4">
          {areas.map(id => {
            const { label, icon: Icon } = sections[id];
            return (
              <button key={id} type="button" data-settings-area={id} aria-pressed={id === area} onClick={() => choose(id)}
                className={cn(control, 'h-9 justify-start', id === area && 'glass-convex glass-current text-g-ink')}>
                <Icon className="size-4" />{label}
              </button>
            );
          })}
        </nav>}
        <nav aria-label="Settings" className="min-h-0 flex-1 space-y-5 overflow-y-auto border-t border-g-line px-3 py-4">
          {groups.map(([title, ids]) => (
            <div key={title}>
              <h2 className="eyebrow mb-1.5 px-2.5">{title}</h2>
              {ids.map(id => {
                const { label, icon: Icon } = sections[id];
                const selected = id === active;
                return (
                  <button key={id} ref={selected ? current : undefined} type="button" data-settings-section={id}
                    aria-current={selected ? 'page' : undefined} onClick={() => choose(id)}
                    className={cn(control, 'h-[34px] w-full justify-start gap-2.5', selected && 'glass-convex glass-current text-g-ink')}>
                    <Icon className="size-4" />{id === 'terminal' ? 'Terminal presets' : label}
                    {id === 'hosts' && devices.hosts.length > 0 &&
                      <span className="ms-auto rounded-md bg-g-well px-1.5 text-cap tabular-nums">{devices.hosts.length}</span>}
                  </button>
                );
              })}
            </div>
          ))}
          {!groups.length && !areas.length && <p role="status" className="px-2.5 text-body text-g-muted">No matching settings</p>}
        </nav>
        {area === 'terminal' && <footer className="border-t border-g-line p-3">
          <button type="button" className={cn(control, 'w-full justify-start')}
            onClick={async () => setDocsFailed(!(await founderos.openExternal('https://docs.paradev.com').catch(() => false)))}>
            <ExternalLink className="size-4" />Documentation
          </button>
          {docsFailed && <p role="alert" className="px-2.5 text-cap text-g-warn">Could not open documentation.</p>}
        </footer>}
      </aside>
      <section key={page} aria-label={sections[active].label} data-settings-page={active}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {active === 'usage' ? <UsagePanel initialMachine={page === 'machine'} /> : (
          <div className="min-h-0 flex-1 overflow-y-auto px-10 py-6">
            <div className={cn('mx-auto space-y-5', active === 'build-plugins' ? 'max-w-5xl' : 'max-w-3xl')}>
              <h2 className="pb-2 text-[24px] font-semibold tracking-tight">{sections[active].label}</h2>
              <SettingsControls {...props} />
              {active !== 'apps' && active !== 'build' && active !== 'build-plugins' && active !== 'system' && <OpenParadev section={active} />}
            </div>
          </div>
        )}
      </section>
    </>
  );
}

type Props = Pick<SettingsPage, 'layer' | 'onLayer' | 'onApp' | 'onDevice' | 'onPluginShell'> & {
  start: SettingsView; config: AppConfig; devices: Devices; open: boolean; onOpenChange(open: boolean): void;
};

function SettingsContents({ start, config, devices, layer, onLayer, onApp, onDevice, onPluginShell }: Props) {
  const local = useWorkspaces(config);
  const [page, setPage] = useState<SettingsView>(start);
  const [query, setQuery] = useState('');
  return (
    <SettingsScreen page={page} query={query} onQuery={setQuery} onSelect={next => { setPage(next); setQuery(''); }}
      workspaces={devices.remote?.workspaces ?? local} devices={devices} onRefresh={() => void devices.store.read('manual')}
      layer={layer} onLayer={onLayer} onApp={onApp} onDevice={onDevice} onPluginShell={onPluginShell} />
  );
}

export function TerminalSettings(props: Props) {
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Popup data-settings-popup initialFocus={() => document.querySelector<HTMLInputElement>('[data-plugin-search]') ?? document.querySelector<HTMLInputElement>('[data-settings-search]')}
          finalFocus={() => document.querySelector<HTMLElement>('[data-panel="terminal"]:not([hidden]) [data-pane-id][data-active] .xterm-helper-textarea')}
          className="fixed inset-0 z-[95] flex flex-col bg-[var(--app-veil)] text-g-ink outline-none">
          <div className={cn('shrink-0 [-webkit-app-region:drag]', isMac ? 'h-11' : 'h-2')} />
          <div className="flex min-h-0 flex-1"><SettingsContents {...props} /></div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
