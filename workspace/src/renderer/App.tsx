import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_APP_ROUTE } from '../shared/apps';
import type { AppConfig, TabId } from '../shared/channels';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { founderos } from './api';
import { AppsTab, type AppNav } from './apps/AppsTab';
import { BuildTab, type BuildCommand } from './build/BuildTab';
import { installControlLens } from './control-lens';
import { DevicePicker } from './shell/DevicePicker';
import { MachinePicker } from './machines/MachinePicker';
import { MachineProvider } from './machines/Machines';
import { ComputersTab } from './machines/ComputersTab';
import { useDevices } from './space/use-sessions';
import { MainSidebar } from './shell/MainSidebar';
import { UsageProvider } from './shell/UsageCenter';
import { WindowPhoto } from './shell/WindowTransparency';
import { appDestination, initialTab, loadLayer, pressTab, saveLayer, type AgentPage, type Nav } from './shell/nav';
import { MemoryView } from './space/MemoryGraph';
import type { Point, TileSpec } from './space/space-model';
import { terminalCommandFor, type TerminalCommand } from './terminal/commands';
import { isTerminalPane } from './terminal/pane-data';
import { disposeTerminal } from './terminal/terminal-runtime';
import { createWorkspaceStores } from './terminal/workspace-stores';
import { TerminalSettings } from './terminal/TerminalSettings';
import type { SettingsView } from './terminal/settings-sections';

function settingsForTab(tab: TabId): SettingsView {
  if (tab === 'memory') return 'system';
  if (tab === 'agents') return 'build';
  return tab === 'computers' ? 'machine' : tab;
}

export function App() {
  const reducedMotion = useReducedMotion();
  useEffect(() => installControlLens(reducedMotion), [reducedMotion]);
  const [stores] = useState(() => createWorkspaceStores({
    onPaneGone(pane) {
      if (isTerminalPane(pane)) disposeTerminal(pane.id);
    },
  }));
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  // Which screen is open, and whether its layer of the sidebar shows.
  const [nav, setNav] = useState<Nav>(() => ({ tab: initialTab(window.location.hash), layer: loadLayer() }));
  const tab = nav.tab;
  const [startLive, setStartLive] = useState(tab === 'computers');
  useEffect(() => { if (tab !== 'computers') setStartLive(false); }, [tab]);
  const [settingsPage, setSettingsPage] = useState<SettingsView | null>(null);
  const settingsOpen = settingsPage !== null;
  const workspace = tab === 'build' || tab === 'terminal';
  const [agentPage, setAgentPage] = useState<AgentPage>('/agents');
  const devices = useDevices(workspace || tab === 'agents' || settingsOpen);
  // Keep sessions, pages and the selected memory in place across tab switches.
  const [visited, setVisited] = useState<Partial<Record<TabId, boolean>>>(() => ({ [tab]: true }));
  const [buildCommand, setBuildCommand] = useState<BuildCommand | null>(null);
  const [termCommand, setTermCommand] = useState<TerminalCommand | null>(null);
  useEffect(() => { if (tab !== 'terminal') setTermCommand(null); }, [tab]);
  const [appNav, setAppNav] = useState<AppNav>({ route: DEFAULT_APP_ROUTE, seq: 0 });
  const [reload, setReload] = useState<{ tab: TabId; seq: number }>({ tab: 'build', seq: 0 });
  const [card, setCard] = useState<{ spec: TileSpec; seq: number; at?: Point } | null>(null);
  const seq = useRef(0);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const openSettings = useCallback(() => setSettingsPage(settingsForTab(tabRef.current)), []);

  const visit = (t: TabId) => setVisited((v) => (v[t] ? v : { ...v, [t]: true }));
  // The menu and its shortcuts change the screen and leave the layer as it is.
  const select = useCallback((t: TabId) => {
    setNav((n) => (n.tab === t ? n : { ...n, tab: t }));
    visit(t);
  }, []);
  // A press in the main sidebar also shows the layer, or folds it on the open screen.
  const press = useCallback((t: TabId) => {
    setNav((n) => pressTab(n, t));
    visit(t);
  }, []);
  const setLayer = useCallback((layer: boolean) => setNav((n) => (n.layer === layer ? n : { ...n, layer })), []);
  const selectDevice = (id: string | null) => {
    setTermCommand(null);
    void devices.store.select(id);
    if (id) setLayer(true);
  };
  const openApp = useCallback((route: string, request = ++seq.current) => {
    const target = appDestination(route);
    if (!target) return;
    setSettingsPage(null);
    if (target.tab === 'apps') setAppNav({ route, seq: request });
    if (target.tab === 'agents') setAgentPage(target.page);
    select(target.tab);
  }, [select]);
  useEffect(() => saveLayer(nav.layer), [nav.layer]);

  useEffect(() => {
    founderos.config().then(setConfig, (err: unknown) => setConfigError(String(err)));
  }, []);

  useEffect(
    () =>
      founderos.onMenu((cmd) => {
        // Electron accelerators bypass dialog focus, including Cmd+W on a live shell.
        const dismiss = document.querySelector<HTMLButtonElement>('[data-vm-cancel]') ??
          document.querySelector<HTMLButtonElement>('[data-canvas-picker][aria-expanded="true"], [data-canvas-create][aria-expanded="true"]') ??
          document.querySelector<HTMLButtonElement>(
          '[data-settings-close], [data-usage-close], [data-side-theme][aria-expanded="true"], [data-preset-trigger][aria-expanded="true"], [data-apps-customize][aria-expanded="true"], [data-machine-picker][aria-expanded="true"]',
        );
        if (dismiss) {
          if (cmd.type === 'close-terminal') dismiss.click();
          return;
        }
        const n = ++seq.current;
        switch (cmd.type) {
          case 'terminal-settings':
            openSettings();
            break;
          case 'select-tab':
            select(cmd.tab);
            break;
          case 'new-terminal':
            // A new tab opens TERMINAL from anywhere.
            select('terminal');
            setTermCommand({ type: 'new', seq: n });
            break;
          case 'close-terminal':
          case 'split-terminal':
          case 'focus-pane': {
            if (cmd.type === 'focus-pane' && tabRef.current === 'build') setBuildCommand({ step: cmd.step, seq: n });
            const type = terminalCommandFor(cmd);
            if (type && tabRef.current === 'terminal') setTermCommand({ type, seq: n });
            break;
          }
          case 'reload-app':
            setReload({ tab: tabRef.current, seq: n });
            break;
          case 'open-app':
            openApp(cmd.route, n);
            break;
        }
      }),
    [select, openSettings, openApp],
  );

  return (
    <UsageProvider><TooltipProvider>
      <MachineProvider active={(workspace || tab === 'computers') && !settingsOpen} computers={tab === 'computers'}
        onComputers={() => select('computers')}
        reloadSeq={reload.tab === 'computers' ? reload.seq : 0} onPlace={(machineKey, at) => {
          setCard({ spec: { kind: 'machine', machineKey }, seq: ++seq.current, at });
          select('build');
        }}>
      <WindowPhoto />
      {/* Keep terminal hosts mounted and measured behind Settings, including during a font change. */}
      <div className="app" style={settingsOpen && config ? { visibility: 'hidden' } : undefined}>
        <MainSidebar nav={nav} onPress={press} onSettings={openSettings} config={config}>
          {workspace && <DevicePicker devices={devices} onSelect={selectDevice} />}
          {workspace && config && <MachinePicker build={tab === 'build'} />}
        </MainSidebar>

        <main className="panels">
          {!config && <div className="boot">{configError ? `Could not start: ${configError}` : 'Starting…'}</div>}
          {config && (
            <>
              <BuildTab
                stores={stores}
                devices={devices}
                command={buildCommand}
                terminal={visited.terminal ? { active: tab === 'terminal', command: termCommand, onSettings: openSettings } : null}
                onPlugins={() => setSettingsPage('build-plugins')}
                config={config}
                active={tab === 'build'}
                agentsOpen={tab === 'agents'}
                agentNav={{ page: agentPage, onPage: setAgentPage }}
                onShowBuild={() => select('build')}
                onGraph={() => select('memory')}
                reloadSeq={reload.tab === 'build' || reload.tab === 'agents' ? reload.seq : 0}
                layer={nav.layer}
                onLayer={setLayer}
                card={card}
              />
              {visited.memory && (
                <section className="panel flex flex-col" data-panel="memory" hidden={tab !== 'memory'}>
                  <MemoryView active={tab === 'memory' && !settingsOpen} revision={reload.tab === 'memory' ? reload.seq : 0} />
                </section>
              )}
              {tab === 'computers' && <section className="panel" data-panel="computers"><ComputersTab startLive={startLive} /></section>}
              {visited.apps && (
                <section className="panel" data-panel="apps" hidden={tab !== 'apps'}>
                  <AppsTab
                    onSystemLink={openApp}
                    config={config}
                    nav={appNav}
                    onSettings={openSettings}
                    reloadSeq={reload.tab === 'apps' ? reload.seq : 0}
                    layer={nav.layer}
                    onCard={(app) => {
                      setCard({ spec: { kind: 'page', route: app.route, label: app.label }, seq: ++seq.current });
                      select('build');
                    }}
                  />
                </section>
              )}
            </>
          )}
        </main>
      </div>
      {config && <TerminalSettings start={settingsPage ?? settingsForTab(tab)} config={config} devices={devices} open={settingsOpen}
        onOpenChange={open => setSettingsPage(open ? settingsForTab(tab) : null)}
        onPluginShell={() => {
          setSettingsPage(null);
          select('build');
          setBuildCommand({ step: 'plugin-shell', seq: ++seq.current });
        }}
        layer={nav.layer} onLayer={setLayer} onApp={openApp} onDevice={selectDevice} />}
      </MachineProvider>
    </TooltipProvider></UsageProvider>
  );
}
