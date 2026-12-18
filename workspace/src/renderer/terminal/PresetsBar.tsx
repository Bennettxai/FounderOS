/**
 * Terminal's quick launch bar. Its menu adapts Paradev's PresetsBar and
 * BuiltinPresetBarItem (MIT, see THIRD_PARTY_NOTICES.md). The preferences
 * only arrange built-in commands. A hidden preset stays in the + menu.
 */
import { Button } from '@superset/ui/button';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@superset/ui/context-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@superset/ui/tooltip';
import { ChevronDown, ChevronUp, Eye, EyeOff, GripVertical, Settings, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useStore } from 'zustand';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { presetLabel, type PresetId } from '../../shared/presets';
import { presetName } from './pane-data';
import { DEFAULT_PRESETS, movePreset, presetPrefs } from './preset-prefs';
import { PresetIcon } from './PresetIcon';

type Props = {
  disabled?: (preset: PresetId) => boolean;
  onOpen(preset: PresetId, target: 'tab' | 'split'): void;
  onSettings(): void;
};

const control = 'glass-row glass-transition inline-flex h-7 min-w-7 items-center justify-center rounded-input text-cap text-g-muted outline-none hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-25';
const choice = (active: boolean) => cn(control, 'flex-1 px-2', active && 'glass-convex glass-current text-g-ink');

function toggle(id: PresetId) {
  presetPrefs.setState(({ hidden }) => ({
    hidden: hidden.includes(id) ? hidden.filter(p => p !== id) : [...hidden, id],
  }));
}

function CustomizePresets() {
  const { order, hidden } = useStore(presetPrefs);
  return (
    <Popover>
      <PopoverTrigger render={<button type="button" data-preset-trigger aria-label="Terminal presets" title="Customize terminal presets"
        className="inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-2 rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground" />}>
        <SlidersHorizontal className="size-3.5" />
        {hidden.length === order.length && 'Customize bar'}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[296px] p-3 [--gl-float-face:var(--gl-solid)]" data-preset-options>
        <PresetOptions popover />
      </PopoverContent>
    </Popover>
  );
}

export function PresetOptions({ popover = false }: { popover?: boolean }) {
  const { order, hidden, iconsOnly, target, shown } = useStore(presetPrefs);
  const [dragging, setDragging] = useState<PresetId | null>(null);
  const move = (id: PresetId, to: number) => presetPrefs.setState({ order: movePreset(order, id, to) });
  const Title = popover ? PopoverTitle : 'h3';
  return (
    <>
        <div className="mb-2 flex items-center justify-between">
          <Title className="text-body font-medium">Terminal presets</Title>
          <button type="button" className={cn(control, 'px-2')} onClick={() => presetPrefs.setState(DEFAULT_PRESETS)}>Reset</button>
        </div>
        {order.map((id, index) => {
          const visible = !hidden.includes(id);
          const label = presetLabel(id);
          return (
            <div key={id} data-preset-row={id}
              className={cn('flex h-9 items-center rounded-input text-body', dragging === id ? 'opacity-50' : dragging && 'hover:bg-g-card-2')}
              onDragOver={event => { if (dragging) event.preventDefault(); }}
              onDrop={event => {
                if (!dragging) return;
                event.preventDefault();
                move(dragging, index);
                setDragging(null);
              }}>
              <span draggable title={`Drag ${label} to reorder`} className="grid size-7 cursor-grab place-items-center text-g-dim active:cursor-grabbing"
                onDragStart={event => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-founderos-preset', id);
                  setDragging(id);
                }}
                onDragEnd={() => setDragging(null)}>
                <GripVertical aria-hidden="true" className="size-4" />
              </span>
              <button type="button" className={cn(control, 'flex-1 justify-start gap-2 px-1 text-body', visible && 'text-g-ink')}
                aria-pressed={visible} aria-label={`Show ${label} in bar`} title={visible ? 'Hide from bar' : 'Show in bar'}
                onClick={() => toggle(id)}>
                <PresetIcon id={id} className="size-4" /> {label}
                {visible ? <Eye className="ms-auto size-3.5 text-g-muted" /> : <EyeOff className="ms-auto size-3.5 text-g-dim" />}
              </button>
              <button type="button" className={cn(control, 'ms-2')} aria-label={`Move ${label} up`} disabled={!index}
                onClick={() => move(id, index - 1)}><ChevronUp className="size-4" /></button>
              <button type="button" className={control} aria-label={`Move ${label} down`} disabled={index === order.length - 1}
                onClick={() => move(id, index + 1)}><ChevronDown className="size-4" /></button>
            </div>
          );
        })}
        <div className="mt-2 grid grid-cols-[70px_1fr] items-center gap-y-2 border-t border-g-line pt-3 text-cap text-g-muted">
          Display
          <div role="group" aria-label="Preset style" className="flex gap-1">
            <button type="button" className={choice(!iconsOnly)} aria-pressed={!iconsOnly} onClick={() => presetPrefs.setState({ iconsOnly: false })}>With labels</button>
            <button type="button" className={choice(iconsOnly)} aria-pressed={iconsOnly} onClick={() => presetPrefs.setState({ iconsOnly: true })}>Icons only</button>
          </div>
          Open in
          <div role="group" aria-label="Preset launch" className="flex gap-1">
            <button type="button" className={choice(target === 'tab')} aria-pressed={target === 'tab'} onClick={() => presetPrefs.setState({ target: 'tab' })}>New tab</button>
            <button type="button" className={choice(target === 'split')} aria-pressed={target === 'split'} onClick={() => presetPrefs.setState({ target: 'split' })}>Split right</button>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between border-t border-g-line pt-2 text-faint text-g-muted">
          {popover ? 'Restore from the + menu' : 'Every preset stays available in the + menu.'}
          <button type="button" className={cn(control, 'px-2')} onClick={() => presetPrefs.setState({ shown: !shown })}>
            {shown ? 'Hide bar' : 'Show bar'}
          </button>
        </div>
    </>
  );
}

export function PresetsBar({ disabled, onOpen, onSettings }: Props) {
  const { order, hidden, iconsOnly, target, shown } = useStore(presetPrefs);
  if (!shown) return null;
  return (
    <div className="flex h-10 min-w-0 shrink-0 items-center gap-1.5 overflow-x-auto overflow-y-hidden bg-background px-2"
      style={{ scrollbarWidth: 'none' }} data-presets-bar="">
      <button type="button" data-terminal-settings aria-haspopup="dialog" className={cn(control, 'shrink-0 gap-1.5 px-2')}
        onClick={onSettings} title="Terminal settings"><Settings className="size-3.5" />Settings</button>
      <CustomizePresets />
      {order.filter(id => !hidden.includes(id)).map(id => {
        const off = disabled?.(id) ?? false;
        return (
          <ContextMenu key={id}>
            <ContextMenuTrigger asChild>
              <div>
                <Tooltip delayDuration={500}>
                  <TooltipTrigger asChild>
                    <Button type="button" variant="ghost" size="sm"
                      className="h-7 min-w-7 shrink-0 gap-2 rounded-md px-2 text-xs font-normal text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                      data-preset={id} aria-label={presetLabel(id)} disabled={off} onClick={() => onOpen(id, target)}>
                      <PresetIcon id={id} className="size-4 shrink-0" />
                      {!iconsOnly && <span>{presetName(id)}</span>}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {presetLabel(id)} · {target === 'tab' ? 'New tab' : 'Split right'}
                  </TooltipContent>
                </Tooltip>
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem disabled={off} onSelect={() => onOpen(id, 'tab')}>Open in New Tab</ContextMenuItem>
              <ContextMenuItem disabled={off} onSelect={() => onOpen(id, 'split')}>Open in Split Pane</ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => toggle(id)}>Hide From Bar</ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        );
      })}
    </div>
  );
}
