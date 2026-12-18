import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Columns3, LayoutGrid } from 'lucide-react';
import type { Devices } from '../space/use-sessions';
import { TerminalTab } from './TerminalTab';
import { RemoteTerminal } from './RemoteTerminal';
import { CanvasStack } from './CanvasStack';

type Props = ComponentProps<typeof TerminalTab> & {
  devices: Devices;
  stack: Omit<ComponentProps<typeof CanvasStack>, 'active' | 'command' | 'onSettings'>;
  sidebar: ReactNode;
  name: string;
  enabled: boolean;
  stackButton: ReactNode;
  notice: ReactNode;
  onShowBuild(): void;
};

export function TerminalArea({ devices, sidebar, name, stack, enabled, stackButton, notice, onShowBuild, ...tab }: Props) {
  const [workspaces, setWorkspaces] = useState(false);
  const [localVisited, setLocalVisited] = useState(false);
  const count = stack.sessions.length;
  const mirror = enabled && !workspaces;
  const local = tab.active && !mirror && !devices.selected;
  useEffect(() => { if (local) setLocalVisited(true); }, [local]);
  useEffect(() => { if (!tab.active || !enabled) setWorkspaces(false); }, [tab.active, enabled]);

  // A close or split must only run in the view that received the shortcut.
  const last = useRef<{ seq: number; mirror: boolean } | null>(null);
  const command = tab.command && tab.command.seq === last.current?.seq && (mirror || last.current.mirror) ? null : tab.command;
  useEffect(() => { if (command) last.current = { seq: command.seq, mirror }; }, [command, mirror]);
  const normal = { ...tab, active: tab.active && !mirror, command: mirror ? null : command };
  const button = 'flex h-7 shrink-0 items-center gap-1.5 rounded-input px-2 text-g-muted hover:text-g-ink aria-pressed:bg-g-card-2 aria-pressed:text-g-ink focus-visible:glass-focus';

  return <section className="panel" data-panel="terminal" hidden={!tab.active}>
    <div className="flex h-full flex-col">
      {enabled && <div className="flex h-10 flex-none items-center gap-1 border-b border-g-line px-2 text-cap" data-stack-switch>
        <button className={button} type="button" aria-pressed={mirror} onClick={() => setWorkspaces(false)}>
          <Columns3 className="size-3.5" /> Canvas stack · {count}
        </button>
        <button className={button} type="button" aria-pressed={!mirror} onClick={() => setWorkspaces(true)}>Workspaces</button>
        <button className={button + ' ms-auto min-w-0 shrink'} type="button" onClick={onShowBuild} title="Back to Build">
          <LayoutGrid className="size-3.5 shrink-0" /> <span className="truncate">{name}</span>
        </button>
      </div>}
      {mirror && tab.active && <div className="flex min-h-0 flex-1">
        {tab.layer && sidebar}
        <div className="relative flex min-w-0 flex-1">
          <CanvasStack {...stack} active command={command} onSettings={tab.onSettings} />
          {!count && <div data-empty-mirror className="absolute inset-x-0 top-1/2 flex flex-col items-center gap-2 text-body text-g-muted">
            <span>No terminals on this canvas</span>
            {stackButton}
          </div>}
        </div>
      </div>}
      {tab.active && notice}
      <div hidden={mirror} className="min-h-0 flex-1">
        {!devices.selected && (localVisited || local) && <TerminalTab {...normal} />}
        <RemoteTerminal devices={devices} {...normal} />
      </div>
    </div>
  </section>;
}
