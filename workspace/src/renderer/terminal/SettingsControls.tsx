import { ChevronRight, Minus, Plus, RefreshCw } from 'lucide-react';
import { useStore } from 'zustand';
import { cn } from '@/lib/utils';
import { TERMINAL_PRESETS } from '../../shared/presets';
import { isMac } from '../api';
import { AppsOptions } from '../apps/AppsCustomize';
import { buildPrefs } from '../build/build-prefs';
import { BuildPlugins } from '../build/BuildPlugins';
import { workspaceLabel } from '../format';
import { ThemeSettings } from '../shell/WindowTransparency';
import type { Devices } from '../space/use-sessions';
import { shortcutLabels } from './keys';
import { panelPrefs, usePanelPrefs } from './panel/panel-store';
import { PresetIcon } from './PresetIcon';
import { PresetOptions } from './PresetsBar';
import { ProjectAvatar, useProjectAvatars } from './ProjectAvatar';
import type { SettingsView } from './settings-sections';
import { DEFAULT_DISPLAY, MAX_FONT, MIN_FONT, terminalDisplay } from './theme';
import { groupByProject, type Workspace } from './workspaces';

export type SettingsPage = {
  page: SettingsView;
  onSelect(view: SettingsView): void;
  devices: Pick<Devices, 'hosts' | 'reading' | 'selected' | 'error'>;
  workspaces: Workspace[];
  layer: boolean;
  onLayer(shown: boolean): void;
  onRefresh(): void;
  onPluginShell(): void;
  onDevice(id: string | null): void;
  onApp(route: '/org' | '/integrations' | '/analytics'): void;
};

export const control = 'glass-row glass-transition inline-flex h-8 items-center justify-center gap-2 rounded-input px-2.5 text-body text-g-muted outline-none hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-50';
const panel = 'rounded-nested border border-g-line bg-g-card-2 px-5 py-2';
const row = 'flex flex-wrap items-center justify-between gap-3 border-b border-g-line py-3 text-body last:border-b-0';

function Choice<T extends string>({ label, value, choices, onChange }: {
  label: string; value: T; choices: [T, string][]; onChange(next: T): void;
}) {
  return (
    <div className={row}>
      {label}
      <div role="group" aria-label={label} className="flex rounded-input bg-g-well p-0.5">
        {choices.map(([key, text]) => (
          <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}
            className={cn(control, value === key && 'glass-convex glass-current text-g-ink')}>{text}</button>
        ))}
      </div>
    </div>
  );
}

function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange(next: boolean): void }) {
  return (
    <label className={cn(row, 'cursor-pointer')}>
      {label}
      <input type="checkbox" role="switch" checked={value} onChange={e => onChange(e.currentTarget.checked)}
        className="size-4 cursor-pointer accent-[var(--g-accent)] focus-visible:glass-focus" />
    </label>
  );
}

function CanvasOptions() {
  const { dots, snap, orbit } = useStore(buildPrefs);
  return (
    <div className={panel}>
      <Toggle label="Show dot grid" value={dots} onChange={dots => buildPrefs.setState({ dots })} />
      <Toggle label="Snap to card edges and centres" value={snap} onChange={snap => buildPrefs.setState({ snap })} />
      <Toggle label="Chat orbit light" value={orbit} onChange={orbit => buildPrefs.setState({ orbit })} />
    </div>
  );
}

function Theme() {
  return <div className={panel}><h3 className="pt-2 text-body font-medium">Theme</h3><ThemeSettings /></div>;
}

function Appearance() {
  const { fontSize, cursorStyle, cursorBlink } = useStore(terminalDisplay);
  return (
    <>
      <Theme />
      <div className={panel}>
        <div className={row}>
          <span>Font size <span className="ms-2 text-g-muted">JetBrains Mono</span></span>
          <div className="flex items-center gap-1">
            <button type="button" className={control} aria-label="Decrease font size" disabled={fontSize <= MIN_FONT}
              onClick={() => terminalDisplay.setState({ fontSize: fontSize - 1 })}><Minus className="size-4" /></button>
            <output className="w-14 text-center tabular-nums">{fontSize} px</output>
            <button type="button" className={control} aria-label="Increase font size" disabled={fontSize >= MAX_FONT}
              onClick={() => terminalDisplay.setState({ fontSize: fontSize + 1 })}><Plus className="size-4" /></button>
            <button type="button" className={control} onClick={() => terminalDisplay.setState({ fontSize: DEFAULT_DISPLAY.fontSize })}>Reset</button>
          </div>
        </div>
        <Choice label="Cursor shape" value={cursorStyle} choices={[['block', 'Block'], ['bar', 'Bar'], ['underline', 'Underline']]}
          onChange={cursorStyle => terminalDisplay.setState({ cursorStyle })} />
        <Toggle label="Blink cursor" value={cursorBlink} onChange={cursorBlink => terminalDisplay.setState({ cursorBlink })} />
      </div>
    </>
  );
}

function PanelOptions({ git }: { git: boolean }) {
  const prefs = usePanelPrefs();
  return (
    <div className={panel}>
      {git ? <>
        <Choice label="Compare" value={prefs.scope} choices={[['all', 'All changes'], ['uncommitted', 'Uncommitted']]}
          onChange={scope => panelPrefs.set({ scope })} />
        <Choice label="Changed files" value={prefs.layout} choices={[['list', 'List'], ['folders', 'Folders']]}
          onChange={layout => panelPrefs.set({ layout })} />
      </> : <>
        <Choice label="Right panel" value={prefs.tab} choices={[['changes', 'Changes'], ['files', 'Files']]}
          onChange={tab => panelPrefs.set({ tab })} />
        <Choice label="Diff view" value={prefs.diffStyle} choices={[['unified', 'Unified'], ['split', 'Split']]}
          onChange={diffStyle => panelPrefs.set({ diffStyle })} />
      </>}
    </div>
  );
}

function Shortcuts() {
  const keys = shortcutLabels(isMac);
  return (
    <dl className={panel}>
      {[
        ['Settings', isMac ? '⌘,' : 'Ctrl+,'], ['New terminal tab', keys.newTab], ['Close pane', keys.closePane],
        ['Split right', keys.splitRight], ['Split down', keys.splitDown], ['Previous pane', isMac ? '⌘[' : 'Ctrl+Shift+['],
        ['Next pane', isMac ? '⌘]' : 'Ctrl+Shift+]'], ['New line in an agent prompt', isMac ? '⇧Enter' : 'Shift+Enter'],
      ].map(([label, key]) => (
        <div key={label} className={row}>
          <dt>{label}</dt><dd><kbd className="rounded-md border border-g-line bg-g-well px-2 py-1 text-cap">{key}</kbd></dd>
        </div>
      ))}
    </dl>
  );
}

function LinkRow({ label, action, route }: { label: string; action(): void; route?: string }) {
  return (
    <button type="button" data-settings-route={route} className={cn(control, 'h-11 w-full justify-between bg-g-card-2 px-4 text-g-ink')} onClick={action}>
      {label}<ChevronRight className="size-4 text-g-muted" />
    </button>
  );
}

export function SettingsControls({ page, onSelect, devices, layer, onLayer, workspaces, onRefresh, onApp, onDevice, onPluginShell }: SettingsPage) {
  const avatars = useProjectAvatars(page === 'projects' ? workspaces : null, devices.selected?.id);
  switch (page) {
    case 'apps':
      return <div className={cn(panel, 'py-4')}><AppsOptions /></div>;
    case 'build':
      return <><CanvasOptions /><Theme /></>;
    case 'build-plugins':
      return <BuildPlugins onShell={onPluginShell} />;
    case 'system':
      return <>
        <Theme />
        <div className="space-y-1">
          <LinkRow label="Appearance" action={() => onSelect('appearance')} />
          <LinkRow label="Usage" action={() => onSelect('usage')} />
          <LinkRow label="Machine resources" action={() => onSelect('machine')} />
          <LinkRow label="Hosts" action={() => onSelect('hosts')} />
        </div>
        <div className="space-y-1">
          {([['Connections', '/integrations'], ['Analytics', '/analytics']] as const).map(([label, route]) =>
            <LinkRow key={route} label={label} route={route} action={() => onApp(route)} />)}
        </div>
      </>;
    case 'account':
      return <LinkRow label="Plans and account usage" action={() => onSelect('usage')} />;
    case 'billing':
      return <LinkRow label="View plan limits" action={() => onSelect('usage')} />;
    case 'cloud-usage':
      return <LinkRow label="View token usage" action={() => onSelect('usage')} />;
    case 'appearance':
      return <Appearance />;
    case 'behavior':
      return <div className={panel}><Toggle label="Show workspace sidebar" value={layer} onChange={onLayer} /></div>;
    case 'keyboard':
      return <Shortcuts />;
    case 'git':
    case 'files':
      return <PanelOptions git={page === 'git'} />;
    case 'agents':
      return <>
        <div className={panel}>
          {TERMINAL_PRESETS.filter(p => p.command).map(p => (
            <div key={p.id} className={row}>
              <span className="flex items-center gap-2"><PresetIcon id={p.id} className="size-4" />{p.label}</span>
              <code className="select-text text-g-muted">{p.command}</code>
            </div>
          ))}
        </div>
        <LinkRow label="Customize terminal presets" action={() => onSelect('terminal')} />
      </>;
    case 'terminal':
      return <div className={cn(panel, 'py-4')}><PresetOptions /></div>;
    case 'organization':
      return <LinkRow label="FounderOS org chart" action={() => onApp('/org')} />;
    case 'integrations':
      return <LinkRow label="FounderOS connections" action={() => onApp('/integrations')} />;
    case 'projects': {
      const projects = groupByProject(workspaces.filter(w => w.type !== 'builtin' && !w.unlisted));
      return <div className={panel}>
        <h3 className={cn(row, 'text-g-muted')}>{devices.selected?.name ?? 'This Mac'}</h3>
        {projects.map(p => (
          <details key={p.id} className="group border-b border-g-line last:border-b-0">
            <summary className="flex cursor-pointer list-none items-center gap-2 py-3 text-body focus-visible:glass-focus">
              <ChevronRight className="size-4 shrink-0 text-g-muted group-open:rotate-90" />
              <ProjectAvatar name={p.projectName} src={avatars?.get(p.id)} />
              <span className="truncate">{p.projectName}</span>
              <span className="ms-auto shrink-0 text-g-muted">{p.workspaces.length} {p.workspaces.length === 1 ? 'workspace' : 'workspaces'}</span>
            </summary>
            {p.workspaces.map(w => (
              <div key={w.id} className="flex select-text justify-between gap-3 pb-2 ps-12 text-cap">
                <span className="truncate" title={workspaceLabel(w.name)}>{workspaceLabel(w.name)}</span>
                <span className="truncate text-g-muted" title={w.branch ?? undefined}>{w.branch}</span>
              </div>
            ))}
          </details>
        ))}
        {!projects.length && <p className={row}>No projects listed on this device.</p>}
      </div>;
    }
    case 'hosts':
      return <>
        <div className={panel}>
          <div className={row}>
            <h3>Switch device for Build and Terminal</h3>
            <button type="button" className={control} disabled={devices.reading} onClick={onRefresh}>
              <RefreshCw className={cn('size-4', devices.reading && 'motion-safe:animate-spin')} />Refresh hosts
            </button>
          </div>
          {devices.error && <p className="py-2 text-body text-g-warn" role="alert">{devices.error}</p>}
          {devices.hosts.map(host => {
            const active = devices.selected ? devices.selected.id === host.id : host.local;
            return (
              <button type="button" key={host.id} aria-pressed={active} disabled={!host.online}
                className={cn(control, 'my-1 h-10 w-full justify-between', active && 'glass-convex glass-current text-g-ink')}
                onClick={() => onDevice(host.local ? null : host.id)}>
                {host.name}
                <span className="flex items-center gap-2 text-g-muted">
                  <span className="dot" data-tone={host.online ? 'ok' : 'err'} />
                  {host.local ? 'This Mac' : host.online ? 'Online' : 'Offline'}
                </span>
              </button>
            );
          })}
          {!devices.hosts.length && !devices.error && <p className={row}>{devices.reading ? 'Checking hosts…' : 'No hosts found.'}</p>}
        </div>
        <LinkRow label="Machine resources" action={() => onSelect('machine')} />
      </>;
    case 'mobile':
    case 'security':
      return <LinkRow label="View connected hosts" action={() => onSelect('hosts')} />;
    default:
      return null;
  }
}
