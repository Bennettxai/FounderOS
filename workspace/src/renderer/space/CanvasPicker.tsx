import { Check, ChevronsUpDown, Folder, LayoutGrid, PanelsTopLeft, Pencil, Plus, Search, SquareTerminal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export type CanvasChoice = {
  id: string;
  name: string;
  kind: 'overview' | 'project' | 'custom';
  count: number;
  project?: string;
  projectId?: string;
  unavailable?: boolean;
};

type Props = {
  current: string;
  items: CanvasChoice[];
  onSelect(id: string): void;
  onCreate(name: string): void;
  onRename(id: string, name: string): void;
  onDelete(id: string): void;
  compact?: boolean;
};
type Panel = { mode: 'list' | 'create'; text: string } | { mode: 'rename' | 'delete'; id: string; text: string };

const icons = { overview: LayoutGrid, project: Folder, custom: PanelsTopLeft };
const row = 'glass-transition flex min-w-0 items-center gap-2 rounded-input px-2 text-start text-cap text-g-muted outline-none hover:bg-g-card-2 hover:text-g-ink focus-visible:glass-focus disabled:opacity-45 after:hidden [&_svg]:shrink-0';
const action = cn(row, 'size-7 shrink-0 justify-center p-0 [&_svg]:size-3.5');
const subtitle = (item: CanvasChoice) => item.kind === 'custom' ? item.project ?? 'All projects'
  : item.project !== item.name ? item.project : undefined;
const label = (item: CanvasChoice) => [item.name, subtitle(item)].filter(Boolean).join(' · ');
const scope = (item: CanvasChoice) => item.kind === 'project' ? label(item) : item.project ?? 'All projects';

export function CanvasPicker(props: Props) {
  const { current, items, compact } = props;
  const active = items.find(item => item.id === current);
  const Icon = icons[active?.kind ?? 'overview'];
  const [panel, setPanel] = useState<Panel | null>(null);
  const title = active ? 'Switch canvas, ' + label(active) : 'Switch canvas';
  const create = active ? 'New canvas in ' + scope(active) : 'New canvas';
  return (
    <Popover open={!!panel} onOpenChange={(open, { trigger }) => setPanel(open
      ? { mode: trigger?.hasAttribute('data-canvas-create') ? 'create' : 'list', text: '' } : null)}>
      <div data-space-ui className={cn('pointer-events-auto flex min-w-0 items-center [-webkit-app-region:no-drag]',
        compact ? 'h-7 max-w-44' : 'h-9 flex-none rounded-input border border-g-line bg-g-card-2 pe-1')}>
        <PopoverTrigger render={<button type="button" data-canvas-picker title={title} aria-label={title}
          className={cn(row, 'h-full flex-1 font-medium text-g-ink aria-expanded:text-g-accent',
            compact && 'gap-1.5 rounded-pill px-1.5')} />}>
          <Icon className="size-4 text-g-accent" />
          <span className={cn('flex-1 truncate', compact && '@max-[640px]/canvas:hidden')}>{active?.name ?? 'Canvases'}</span>
          <ChevronsUpDown className={cn('size-3.5 text-g-muted', compact && '@max-[640px]/canvas:hidden')} />
        </PopoverTrigger>
        {!compact && <PopoverTrigger disabled={!active || active.unavailable}
          render={<button type="button" data-canvas-create aria-label={create} title={create} className={action} />}>
          <Plus />
        </PopoverTrigger>}
      </div>
      <PopoverContent data-space-ui data-canvas-menu align="start" side={compact ? 'bottom' : 'right'}
        className="flex max-h-[min(65vh,480px,var(--available-height))] w-[308px] flex-col overflow-auto p-2 [--gl-float-face:var(--gl-solid)]">
        {panel && <CanvasMenu {...props} panel={panel} setPanel={setPanel} />}
      </PopoverContent>
    </Popover>
  );
}

export function CanvasMenu({ current, items, compact, onSelect, onCreate, onRename, onDelete, panel, setPanel }:
  Props & { panel: Panel; setPanel(panel: Panel | null): void }) {
  const target = items.find(item => 'id' in panel ? item.id === panel.id && item.kind === 'custom' : item.id === current);
  const text = panel.text.trim();
  const change = (value: string) => setPanel({ ...panel, text: value });

  if (panel.mode === 'list') {
    const words = text.toLowerCase().split(/\s+/);
    const matches = items.filter(item => words.every(word => label(item).toLowerCase().includes(word)));
    return <>
      <div className="flex shrink-0 items-center justify-between ps-2 pb-1">
        <PopoverTitle className="text-body">Canvases</PopoverTitle>
        <button type="button" data-canvas-create={compact || undefined} className={cn(row, 'h-7 gap-1 text-g-accent')}
          disabled={!target || target.unavailable} onClick={() => setPanel({ mode: 'create', text: '' })}>
          <Plus className="size-3.5" /> New canvas
        </button>
      </div>
      <label className="mb-1.5 flex h-8 shrink-0 items-center gap-2 rounded-input bg-g-card-2 px-2 text-g-muted focus-within:glass-focus">
        <Search className="size-3.5 shrink-0" />
        <input autoFocus type="search" aria-label="Find a canvas or project" placeholder="Find a canvas or project"
          className="min-w-0 flex-1 bg-transparent text-cap text-g-ink outline-none select-text"
          value={panel.text} onChange={e => change(e.target.value)} />
      </label>
      <div className="min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
        {matches.map(item => {
          const active = item.id === current;
          const Icon = active ? Check : icons[item.kind];
          const sessions = item.count + ' live terminal session' + (item.count === 1 ? '' : 's');
          const title = label(item) + ' · ' + (item.unavailable ? 'Unavailable' : sessions);
          return <div key={item.id} className={cn('flex items-center rounded-input', active && 'bg-g-card-2')}>
            <button type="button" data-canvas-choice={item.id} aria-current={active || undefined} disabled={item.unavailable}
              className={cn(row, 'flex-1 py-2 text-body text-g-ink')} title={title} aria-label={title}
              onClick={() => { onSelect(item.id); setPanel(null); }}>
              <Icon className={cn('size-4', active ? 'text-g-accent' : 'text-g-muted')} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.name}</span>
                {subtitle(item) && <span className="block truncate text-faint text-g-muted">{subtitle(item)}</span>}
              </span>
              <span className="flex items-center gap-1 text-cap text-g-muted tabular-nums">
                {item.unavailable ? 'Unavailable' : <><SquareTerminal className="size-3.5" />{item.count}</>}
              </span>
            </button>
            {item.kind === 'custom' && <>
              <button type="button" data-canvas-rename={item.id} aria-label={'Rename ' + label(item)} title="Rename canvas"
                className={action} onClick={() => setPanel({ mode: 'rename', id: item.id, text: item.name })}><Pencil /></button>
              <button type="button" data-canvas-delete={item.id} aria-label={'Delete ' + label(item)} title="Delete canvas"
                className={cn(action, 'hover:text-g-err')} onClick={() => setPanel({ mode: 'delete', id: item.id, text: '' })}><Trash2 /></button>
            </>}
          </div>;
        })}
        {!matches.length && <p role="status" className="p-3 text-center text-cap text-g-muted">No matching canvases.</p>}
      </div>
    </>;
  }

  const cancel = <button type="button" autoFocus={panel.mode === 'delete'} className={cn(row, 'h-7')}
    onClick={() => setPanel({ mode: 'list', text: '' })}>Cancel</button>;
  if (!target || (panel.mode === 'create' && target.unavailable)) return <>
    <PopoverTitle className="p-2 text-body">Canvas unavailable</PopoverTitle>{cancel}
  </>;
  if (panel.mode === 'delete') return <div className="space-y-2 p-2">
    <PopoverTitle className="break-words text-body">Delete “{target.name}”?</PopoverTitle>
    <p className="break-words text-cap text-g-muted">{scope(target)} · Terminal sessions keep running.</p>
    <div className="flex justify-end gap-1">
      {cancel}
      <button type="button" data-canvas-confirm-delete className={cn(row, 'h-7 text-g-err hover:text-g-err')}
        onClick={() => { onDelete(target.id); setPanel(null); }}>Delete</button>
    </div>
  </div>;

  const rename = panel.mode === 'rename';
  const duplicate = items.some(item => (!rename || item.id !== target.id) && item.projectId === target.projectId &&
    item.name.trim().toLowerCase() === text.toLowerCase());
  const valid = text.length > 0 && text.length <= 64 && !duplicate;
  return <form className="space-y-2 p-2" onSubmit={e => {
    e.preventDefault();
    if (!valid) return;
    if (rename) onRename(target.id, text);
    else onCreate(text);
    setPanel(null);
  }}>
    <PopoverTitle className="text-body">{rename ? 'Rename canvas' : 'New canvas'}</PopoverTitle>
    <p className="truncate text-cap text-g-muted" title={scope(target)}>{scope(target)}</p>
    <input autoFocus data-canvas-name aria-label="Canvas name" placeholder="Canvas name" maxLength={64} autoComplete="off"
      className="h-8 w-full rounded-input bg-g-card-2 px-2 text-body text-g-ink outline-none select-text focus:glass-focus"
      value={panel.text} onFocus={e => e.currentTarget.select()} onChange={e => change(e.target.value)} aria-invalid={duplicate} />
    {duplicate && <p role="alert" className="text-cap text-g-warn">A canvas here already uses that name.</p>}
    <div className="flex justify-end gap-1">
      {cancel}
      <button type="submit" data-canvas-save disabled={!valid} className="btn btn-primary">{rename ? 'Save' : 'Create'}</button>
    </div>
  </form>;
}
