/** Build lists the same folders as Terminal, with each live session under its workspace. */
import {
  Orbit, ChevronDown, ChevronRight, Columns2, Folder, GripVertical, MessageSquarePlus, PanelRight, Plus,
  Palette, Puzzle, RotateCw, Search, SquareTerminal, Trash2,
} from 'lucide-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { ThemeSettings } from '../shell/WindowTransparency';
import { TERMINAL_PRESETS, type PresetId } from '../../shared/presets';
import { workspaceLabel } from '../format';
import { ProjectAvatar, useProjectAvatars } from '../terminal/ProjectAvatar';
import { groupByProject, THIS_MAC_ID, type Workspace } from '../terminal/workspaces';
import { MAX_PINNED, SESSION_DRAG, sessionLabel, type BuildSession } from './sessions';
import type { SessionFeed } from './use-sessions';

const ROW = 'glass-row glass-transition flex h-[30px] min-w-0 flex-none items-center gap-2 rounded-input px-2 text-start text-body text-g-muted outline-none hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-40 [&_svg]:size-4 [&_svg]:flex-none';


type Props = {
  feed: SessionFeed;
  canvasPicker?: ReactNode;
  stackThree?: ReactNode;
  placed: string[];
  pinned: string[];
  current: string | null;
  onNew(preset: PresetId, workspace?: Workspace): void;
  onOpen(id: string): void;
} & ({
  terminal?: false;
  onNewChat(): void;
  onAgents(): void;
  onPlugins(): void;
  onPin(id: string): void;
} | {
  terminal: true;
  onSplit(id: string): void;
}) & {
  onDrag?(id: string | null): void;
};

export function SpaceSidebar(props: Props) {
  const { feed, placed, pinned, current } = props;
  const avatars = useProjectAvatars(feed.loading ? null : feed.workspaces, feed.device?.id);
  const [query, setQuery] = useState('');
  const [onlyActive, setOnlyActive] = useState(false);
  const [folded, setFolded] = useState<string[]>([]);
  const [launch, setLaunch] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const byWorkspace = new Map<string, BuildSession[]>();
  for (const s of feed.sessions) {
    const rows = byWorkspace.get(s.workspaceId) ?? [];
    rows.push(s);
    byWorkspace.set(s.workspaceId, rows);
  }
  const words = query.toLowerCase().trim().split(/\s+/);
  const groups = groupByProject(feed.workspaces.filter(w => {
    const sessions = byWorkspace.get(w.id) ?? [];
    if (onlyActive && !sessions.length) return false;
    const haystack = [w.name, w.projectName, w.branch, ...sessions.flatMap(s => [s.title, s.agent, s.state])].join(' ').toLowerCase();
    return words.every(word => haystack.includes(word));
  }));
  const busy = (ws: Workspace) => Number(byWorkspace.has(ws.id));
  groups.sort((a, b) => Number(b.workspaces.some(busy)) - Number(a.workspaces.some(busy)));

  function presets(ws?: Workspace) {
    const target = ws ?? feed.target;
    return (
      <div className="flex gap-1 px-1 py-1.5">
        {TERMINAL_PRESETS.map(p => (
          <button key={p.id} type="button" className={cn(ROW, 'h-7 flex-1 justify-center gap-1 bg-g-card-2 px-1 text-cap')}
            data-side-terminal={!ws && p.id === 'shell' ? '' : undefined}
            data-side-claude={!ws && p.id === 'claude' ? '' : undefined}
            data-side-codex={!ws && p.id === 'codex' ? '' : undefined}
            disabled={!!feed.device && (!target || !feed.current || feed.creating || !!feed.ending)}
            title={feed.device && !target ? 'Choose a workspace first' : `Start ${p.label} in ${target?.name ?? 'the repo'}`}
            onClick={() => {
              setLaunch(null);
              setQuery('');
              if (ws) setFolded(ids => ids.filter(id => id !== ws.id));
              props.onNew(p.id, target);
            }}>
            {p.id === 'shell' && <SquareTerminal />}{p.label}
          </button>
        ))}
      </div>
    );
  }

  const drag = (e: DragEvent, session: BuildSession) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(SESSION_DRAG, session.paneId);
    props.onDrag?.(session.paneId);
  };

  function sessionRow(s: BuildSession) {
    const { paneId: id, state } = s;
    const pin = pinned.includes(id);
    const here = placed.includes(id);
    const canPin = pin || pinned.length < MAX_PINNED;
    const live = state !== 'ended' && state !== 'disconnected';
    const label = sessionLabel(s);
    return (
      <div key={id} data-session-row={id} data-local-session={s.attach ? undefined : ''} className="ms-3 border-s border-g-line ps-1">
        <div className={cn('group/session relative flex items-center rounded-input hover:bg-g-card-2', id === current && 'glass-current bg-g-card-2')}>
          <button type="button" draggable={!!props.onDrag} onDragStart={e => drag(e, s)} onDragEnd={() => props.onDrag?.(null)}
            onClick={() => props.onOpen(id)} aria-current={current === id || undefined}
            title={props.onDrag ? `${label} · Click to open or drag onto a chat or tab bar` : `Open ${label}`}
            className="flex w-full min-w-0 items-center gap-2 rounded-input px-1.5 py-1 text-start outline-none focus-visible:glass-focus group-hover/session:pe-14 group-focus-within/session:pe-14 active:cursor-grabbing">
            <span className="grid w-3 shrink-0 place-items-center text-g-dim">
              <span className="dot group-hover/session:hidden" data-tone={!live ? 'err' : state === 'working' || state === 'live' ? 'ok' : undefined} />
              {props.onDrag ? <GripVertical className="hidden size-3.5 group-hover/session:block" /> : <SquareTerminal className="hidden size-3.5 group-hover/session:block" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-cap font-medium text-g-ink">{s.title}</span>
              <span className="block truncate text-faint capitalize text-g-muted">{[s.agent, state, pin ? 'side' : here ? props.terminal ? 'open' : 'canvas' : null].filter(Boolean).join(' · ')}</span>
            </span>
          </button>
          <div className="absolute end-0 hidden group-hover/session:flex group-focus-within/session:flex">
            {props.terminal ? <MiniButton data-split-session label={here ? 'Already open' : 'Open beside active terminal'} disabled={here}
              onClick={() => props.onSplit(id)}><Columns2 /></MiniButton> :
            <MiniButton label={pin ? 'Remove from side pane' : canPin ? 'Open in side pane' : 'Remove a terminal from the side pane first'}
              disabled={!canPin} onClick={() => props.onPin(id)}><PanelRight /></MiniButton>}
            <MiniButton label={`End ${label}`} data-end-session disabled={!!feed.ending || (!!feed.device && (!feed.current || feed.creating))}
              onClick={() => { setConfirm(id); setError(null); }}><Trash2 /></MiniButton>
          </div>
        </div>
        {confirm === id && (
          <div className="rounded-input bg-g-card-2 p-2 text-cap" role="alert">
            <p className="break-words text-g-ink">End {s.device ? label : s.title + ' in ' + (s.attach ? 'Paradev' : 'FounderOS')}?</p>
            <p className="mt-1 text-g-muted">This stops the process in every view.</p>
            {error && <p className="break-words py-1 text-g-err">{error}</p>}
            <div className="mt-2 flex justify-end gap-1">
              <button type="button" className={ROW} onClick={() => setConfirm(null)} disabled={!!feed.ending}>Cancel</button>
              <button type="button" data-confirm-end className={cn(ROW, 'text-g-err')} disabled={!!feed.ending}
                onClick={async () => {
                  try { await feed.end(s); setConfirm(null); }
                  catch (err) { setError(err instanceof Error ? err.message : String(err)); }
                }}>{feed.ending ? 'Ending…' : 'End'}</button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <aside data-space-sidebar={props.terminal ? undefined : ''} aria-label={props.terminal ? 'Terminal workspaces' : 'Build workspace'}
      className={cn('flex h-full flex-none flex-col px-2 shadow-[var(--gl-sidebar-edge),1px_0_0_var(--gl-groove)]', props.terminal && 'w-[clamp(220px,18vw,272px)]')}>
      <div className="layer-head">
        {props.terminal ? 'Terminal' : <>Build
          <Popover>
            <PopoverTrigger render={<button type="button" data-side-theme aria-label="Theme settings" title="Theme settings"
              className={cn(ROW, 'ms-auto h-7 px-2 text-cap [-webkit-app-region:no-drag]')} />}>
              <Palette /> Theme
            </PopoverTrigger>
            <PopoverContent side="right" align="start" className="w-[340px] p-4 [--gl-float-face:var(--gl-solid)]">
              <PopoverTitle>Theme</PopoverTitle>
              <ThemeSettings />
            </PopoverContent>
          </Popover>
        </>}
      </div>
      {props.canvasPicker}
      {!props.terminal && <>
        <button type="button" className={ROW} onClick={props.onNewChat} data-side-new-chat><MessageSquarePlus /> New chat</button>
        <button type="button" className={ROW} onClick={props.onAgents} data-side-agents><Orbit /> Agent map</button>
        <button type="button" className={ROW} onClick={props.onPlugins} data-side-plugins><Puzzle /> Plugins</button>
      </>}
      {props.stackThree && <div className="mt-2 flex flex-none items-center rounded-input border border-g-line p-0.5 [&_button]:h-7 [&_button]:flex-1 [&_button]:justify-center">{props.stackThree}</div>}
      <span className="eyebrow mt-2 shrink-0 ps-2">{feed.creating ? 'Starting terminal…' : 'New terminal'}</span>
      {feed.device && (
        <label className="relative mx-1 mt-1.5 flex h-7 flex-none items-center rounded-input bg-g-card-2">
          <select className="h-full w-full appearance-none truncate rounded-input bg-transparent ps-2 pe-6 text-cap text-g-ink outline-none focus-visible:glass-focus"
            aria-label={`New terminal workspace on ${feed.device.name}`} value={feed.target?.id ?? ''}
            disabled={!feed.current || feed.creating} onChange={e => feed.choose?.(e.target.value || null)}>
            <option value="">Choose a workspace</option>
            {groupByProject(feed.workspaces).map(group => (
              <optgroup key={group.id} label={group.projectName}>
                {group.workspaces.map(w => <option key={w.id} value={w.id} disabled={!w.exists}>{group.projectName} / {workspaceLabel(w.name)}</option>)}
              </optgroup>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute end-2 size-3.5 text-g-muted" />
        </label>
      )}
      {presets()}
      <div className="mt-2 flex items-center gap-1 border-t border-g-line px-2 pb-1 pt-3">
        <span className="eyebrow flex-1">Workspaces</span>
        <button type="button" className={cn('rounded-pill px-2 py-1 text-faint outline-none focus-visible:glass-focus', onlyActive ? 'bg-g-card-2 text-g-ink' : 'text-g-muted hover:text-g-ink')}
          aria-pressed={onlyActive} title="Show only workspaces with sessions" onClick={() => setOnlyActive(!onlyActive)}>Active {feed.sessions.filter(s => s.state !== 'ended').length}</button>
        <MiniButton label="Refresh workspaces and sessions" disabled={feed.loading} onClick={feed.refresh}><RotateCw /></MiniButton>
      </div>
      <label className="mx-1 mb-2 flex h-7 flex-none items-center gap-1.5 rounded-input bg-g-card-2 px-2 text-g-muted focus-within:glass-focus">
        <Search className="size-3.5 flex-none" />
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} aria-label="Find a workspace or terminal"
          placeholder="Find workspace or terminal" className="min-w-0 flex-1 bg-transparent text-cap text-g-ink outline-none select-text placeholder:text-g-dim" />
      </label>
      <div data-session-list className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-5 [scrollbar-width:thin]">
        {feed.error && <div className="break-words px-2 py-1 text-cap text-g-warn select-text">{feed.error}</div>}
        {!groups.length && <div className="px-2 py-2 text-cap text-g-muted">{feed.loading ? 'Reading workspaces…' : 'No matching workspaces.'}</div>}
        {groups.map(group => (
          <section key={group.id} data-side-project>
            <div className="flex items-center gap-2 px-2 pb-0.5 pt-2 text-cap font-medium text-g-ink" title={group.projectName}>
              {group.id !== THIS_MAC_ID && <ProjectAvatar name={group.projectName} src={avatars?.get(group.id)} />}
              <span className="truncate">{group.projectName}</span>
            </div>
            {group.workspaces.sort((a, b) => busy(b) - busy(a)).map(ws => {
              const sessions = byWorkspace.get(ws.id) ?? [];
              const open = !folded.includes(ws.id);
              const menu = launch === ws.id;
              const toggle = () => {
                setLaunch(menu ? null : ws.id);
                if (!menu) feed.choose?.(ws.id);
              };
              const Icon = !sessions.length ? Folder : open ? ChevronDown : ChevronRight;
              return (
                <div key={ws.id} data-side-workspace>
                  <div className="flex items-center">
                    <button type="button" className={cn(ROW, 'flex-1')} title={`${ws.name} · ${ws.branch || ws.path}`}
                      disabled={!sessions.length && ws.exists === false} aria-expanded={sessions.length ? open : menu}
                      onClick={() => sessions.length ? setFolded(open ? [...folded, ws.id] : folded.filter(id => id !== ws.id)) : toggle()}>
                      <Icon aria-hidden className="text-g-dim" />
                      <span className="min-w-0 flex-1 truncate">{workspaceLabel(ws.name)}</span>
                      {!!sessions.length && <span className="text-faint text-g-dim">{sessions.length}</span>}
                    </button>
                    <MiniButton label={`New terminal in ${ws.name}`} aria-expanded={menu} disabled={ws.exists === false} onClick={toggle}><Plus /></MiniButton>
                  </div>
                  {menu && presets(ws)}
                  {open && sessions.map(sessionRow)}
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </aside>
  );
}

function MiniButton({ label, children, ...props }: { label: string; children: ReactNode } & React.ComponentProps<'button'>) {
  return (
    <button type="button" aria-label={label} title={label} {...props}
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-pill text-g-muted outline-none hover:bg-[var(--gl-row-press-bg)] hover:text-g-ink focus-visible:glass-focus disabled:opacity-40 [&_svg]:size-3.5">
      {children}
    </button>
  );
}
