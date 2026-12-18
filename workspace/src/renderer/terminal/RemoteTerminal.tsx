import { createWorkspaceStore, usePaneFocus, Workspace as PaneWorkspace, type PaneRegistry } from '@superset/panes';
import { AArrowDown, AArrowUp, Columns2, PanelLeft, Rows2, SquareTerminal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { DeviceHost } from '../../shared/workspace-data';
import type { PresetId } from '../../shared/presets';
import { ParadevRoot } from '../paradev/ParadevRoot';
import { SpaceSidebar } from '../space/SpaceSidebar';
import { sessionLabel, type BuildSession } from '../space/sessions';
import { TerminalBody } from '../space/tiles/TerminalBody';
import type { Devices, SessionFeed } from '../space/use-sessions';
import { closeActivePane, cyclePane, openRemotePane, type TerminalCommand } from './commands';
import { AddTabMenu } from './AddTabMenu';
import { PresetsBar } from './PresetsBar';
import { PresetIcon } from './PresetIcon';
import { focusTerminal, zoomTerminal } from './terminal-runtime';
import type { Workspace } from './workspaces';

type Props = {
  devices: Devices;
  active: boolean;
  command: TerminalCommand | null;
  layer: boolean;
  onLayer(shown: boolean): void;
  onSettings(): void;
};
type Panes = ReturnType<typeof createWorkspaceStore<string>>;
type Split = 'right' | 'bottom';

function RemoteBody({ session, active, focused }: { session: BuildSession; active: boolean; focused: boolean }) {
  usePaneFocus(() => { if (active) focusTerminal(session.paneId); });
  return <TerminalBody session={session} active={active} focused={focused} />;
}

/** Keep one set of tabs per remote device. Selecting a device never starts a shell. */
export function RemoteTerminal(props: Props) {
  const [stores] = useState(() => new Map<string, Panes>());
  const { selected, remote } = props.devices;
  if (!selected || !remote) return null;
  let panes = stores.get(selected.id);
  if (!panes) {
    panes = createWorkspaceStore<string>();
    stores.set(selected.id, panes);
  }
  return <RemoteScreen key={selected.id} {...props} panes={panes} feed={remote} device={selected} />;
}

function RemoteScreen({ devices, device, feed, active, command, layer, onLayer, onSettings, panes }: Props & {
  panes: Panes; feed: SessionFeed; device: DeviceHost;
}) {
  const [notice, setNotice] = useState('');
  const tabs = useStore(panes, state => state.tabs);
  const current = useStore(panes, state => state.getActivePane()?.pane.id ?? null);
  const focused = current ? feed.byId.get(current) : undefined;
  const placed = tabs.flatMap(t => Object.keys(t.panes));
  const handled = useRef(0);

  useEffect(() => {
    if (!feed.current) return;
    for (const tab of tabs) for (const paneId of Object.keys(tab.panes)) {
      if (!feed.byId.has(paneId)) panes.getState().closePane({ tabId: tab.id, paneId });
    }
  }, [tabs, panes, feed.byId, feed.current]);

  function open(id: string, split?: Split) {
    const session = feed.byId.get(id);
    if (!session || session.attach?.hostId !== device.id) return;
    setNotice('');
    feed.choose?.(session.workspaceId);
    openRemotePane(panes, id, split);
  }

  async function start(preset: PresetId, workspace?: Workspace, split?: Split, beside?: string) {
    if (!workspace) {
      onLayer(true);
      return setNotice('Choose a workspace before starting a terminal.');
    }
    setNotice('');
    try {
      const id = await devices.store.start(device.id, workspace.id, preset);
      openRemotePane(panes, id, split, beside);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  const presetDisabled = () => !feed.current || !!feed.creating || !!feed.ending;

  function openPreset(preset: PresetId, target: 'tab' | 'split' = 'tab') {
    const workspace = current ? feed.workspaces.find(w => w.id === focused?.workspaceId) : feed.target;
    void start(preset, workspace, target === 'split' ? 'right' : undefined, current ?? undefined);
  }

  function splitSession(id: string, direction: Split) {
    const session = feed.byId.get(id);
    const workspace = feed.workspaces.find(w => w.id === session?.workspaceId);
    if (workspace) void start('shell', workspace, direction, id);
  }

  useEffect(() => {
    if (!active || !command || command.seq <= handled.current) return;
    handled.current = command.seq;
    switch (command.type) {
      case 'new': openPreset('shell'); break;
      case 'close': closeActivePane(panes); break;
      case 'split-right':
      case 'split-down': if (current) splitSession(current, command.type === 'split-right' ? 'right' : 'bottom'); break;
      case 'previous-pane':
      case 'next-pane': cyclePane(panes, command.type === 'next-pane' ? 'next' : 'previous'); break;
    }
  }, [active, command]);

  const registry: PaneRegistry<string> = {
    remote: {
      getIcon: ({ pane }) => {
        const agent = feed.byId.get(pane.id)?.agent;
        return <PresetIcon id={agent === 'claude' || agent === 'codex' ? agent : 'shell'} className="size-3.5" />;
      },
      getTitle: p => {
        const session = feed.byId.get(p.id);
        return session ? session.title + ' · ' + session.workspace : 'Terminal';
      },
      renderPane: ctx => {
        const session = feed.byId.get(ctx.pane.id);
        return session ? <RemoteBody session={session} active={active} focused={ctx.isActive} /> : null;
      },
    },
  };

  return (
    <div data-remote-terminal={device.id} className="flex h-full min-h-0">
      {layer && <SpaceSidebar terminal feed={feed} current={current} pinned={[]} placed={placed}
        onNew={start} onOpen={id => open(id)} onSplit={id => open(id, 'right')} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-2 px-3 text-cap text-g-muted">
          <button type="button" aria-label={layer ? 'Hide workspaces' : 'Show workspaces'} aria-expanded={layer}
            className="glass-row grid size-7 place-items-center rounded-input outline-none hover:glass-row-hover focus-visible:glass-focus"
            onClick={() => onLayer(!layer)}><PanelLeft className="size-4" /></button>
          <span className="dot" data-tone={device.online ? 'ok' : 'err'} />
          <span className="truncate font-medium text-g-ink">{device.name}</span>
          {focused && <span className="truncate">{focused.project} / {focused.workspace}</span>}
          {feed.creating && <span role="status">Starting…</span>}
        </div>
        {(notice || (!layer && feed.error)) && <div role="status" className="px-4 pb-2 text-cap text-g-warn">{notice || feed.error}</div>}
        {!tabs.length ? (
          <div className="grid min-h-0 flex-1 place-items-center overflow-auto p-5">
            <div className="flex w-full max-w-md flex-col gap-1.5">
              <SquareTerminal className="mb-2 size-6 text-g-muted" />
              <h2 className="text-card-title font-medium text-g-ink">{device.name}</h2>
              <p className="mb-3 text-body text-g-muted">
                {!device.online ? 'This device is offline.' : feed.loading && !feed.sessions.length ? 'Loading remote sessions…' :
                  feed.sessions.length ? 'Open a running session or choose a workspace to start a new one.' : 'Choose a workspace to start a terminal.'}
              </p>
              {feed.sessions.map(s => (
                <button key={s.paneId} type="button" onClick={() => open(s.paneId)} title={sessionLabel(s)}
                  className="glass-row glass-transition flex items-center gap-2 rounded-input bg-g-card-2 px-3 py-2 text-start text-body outline-none hover:glass-row-hover focus-visible:glass-focus">
                  <SquareTerminal className="size-4 shrink-0 text-g-muted" />
                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                  <span className="max-w-[58%] truncate text-cap text-g-muted">{s.project} / {s.workspace}</span>
                </button>
              ))}
              {!layer && <button className="btn self-start" type="button" onClick={() => onLayer(true)}>Show workspaces</button>}
            </div>
          </div>
        ) : (
          <ParadevRoot className="flex min-h-0 flex-1 flex-col">
            <PaneWorkspace<string> store={panes} registry={registry} className="min-h-0 flex-1"
              renderBelowTabBar={() => <PresetsBar disabled={presetDisabled} onOpen={openPreset} onSettings={onSettings} />}
              renderAddTabMenu={({ runAfterClose }) => (
                <AddTabMenu runAfterClose={runAfterClose} onOpen={openPreset} disabled={presetDisabled} />
              )}
              paneActions={[
                { key: 'smaller', label: 'Smaller text', icon: <AArrowDown className="size-3.5" />, onClick: c => zoomTerminal(c.pane.id, -1) },
                { key: 'larger', label: 'Larger text', icon: <AArrowUp className="size-3.5" />, onClick: c => zoomTerminal(c.pane.id, 1) },
                { key: 'right', label: 'New shell to the right', icon: <Columns2 className="size-3.5" />, onClick: c => splitSession(c.pane.id, 'right') },
                { key: 'bottom', label: 'New shell below', icon: <Rows2 className="size-3.5" />, onClick: c => splitSession(c.pane.id, 'bottom') },
                { key: 'close', label: 'Close view and keep running', icon: <X className="size-3.5" />, onClick: c => c.actions.close() },
              ]} />
          </ParadevRoot>
        )}
      </div>
    </div>
  );
}
