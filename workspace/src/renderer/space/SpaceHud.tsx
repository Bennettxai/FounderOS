/**
 * The two floating pills at the top right of the Space: where its data comes
 * from (and whether that is answering right now), and the view controls.
 */
import { Columns3, LayoutGrid, Minus, Plus, PanelRight } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { clampZoom, MAX_ZOOM, MIN_ZOOM } from '../build/viewport';
import { hostOf, timeOfDay } from '../format';
import { stepZoom } from './space-model';
import type { OrgFeed } from './tiles/AgentsBoard';

const PILL = 'glass-float flex h-10 items-center gap-1 rounded-pill px-1.5 text-cap text-g-ink';

function PillButton({
  label,
  children,
  wide,
  ...props
}: { label: string; children: ReactNode; wide?: boolean } & Omit<React.ComponentProps<'button'>, 'children'>) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            className={cn(
              'inline-flex h-7 flex-none items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus disabled:opacity-40 [&_svg]:size-3.5',
              wide ? 'gap-1.5 px-2.5' : 'w-7',
              'aria-pressed:text-g-accent aria-pressed:[&_svg]:stroke-[2.5]',
            )}
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function ZoomControl({ zoom, onZoom }: { zoom: number; onZoom(scale: number): void }) {
  const percent = Math.round(zoom * 100);
  const [sliding, setSliding] = useState(false);
  const cancel = useRef<(() => void) | null>(null);
  const held = useRef(false);
  useEffect(() => () => cancel.current?.(), []);

  function hold(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0 || cancel.current) return;
    const { pointerId, clientX } = e;
    if (e.isTrusted) e.currentTarget.setPointerCapture(pointerId);
    held.current = false;
    const events = new AbortController();
    const timer = window.setTimeout(() => {
      held.current = true;
      setSliding(true);
    }, 280);
    function finish(event?: globalThis.PointerEvent) {
      if (event && event.pointerId !== pointerId) return;
      clearTimeout(timer);
      events.abort();
      cancel.current = null;
      setSliding(false);
    }
    cancel.current = finish;
    const { signal } = events;
    // Drag relative to the press so either button can scrub without a jump.
    window.addEventListener('pointermove', ev => {
      if (!held.current || ev.pointerId !== pointerId) return;
      onZoom(clampZoom((percent + Math.round(ev.clientX - clientX)) / 100));
    }, { signal });
    window.addEventListener('pointerup', finish, { signal });
    window.addEventListener('pointercancel', finish, { signal });
    window.addEventListener('blur', () => finish(), { signal });
    window.addEventListener('keydown', ev => { if (ev.key === 'Escape') finish(); }, { signal });
  }

  const step = (dir: -1 | 1) => ({
    onPointerDown: hold,
    onClick: (e: React.MouseEvent) => {
      if (!held.current || !e.detail) onZoom(stepZoom(zoom, dir));
    },
  });
  return (
    <div data-zoom-control data-sliding={sliding || undefined} role="group" aria-label="Canvas zoom"
      className={cn('flex h-7 w-[clamp(178px,24cqw,248px)] touch-none select-none items-center',
        sliding && 'cursor-ew-resize [&>button:not([data-space-zoom-label])]:w-0 [&>button:not([data-space-zoom-label])]:opacity-0')}>
      <PillButton label="Zoom out (hold and drag)" data-space-zoom-out {...step(-1)}><Minus /></PillButton>
      <input type="range" aria-label="Canvas zoom" aria-valuetext={`${percent}%`}
        min={MIN_ZOOM * 100} max={MAX_ZOOM * 100} step={1} value={percent}
        onChange={e => onZoom(e.currentTarget.valueAsNumber / 100)}
        className="h-7 min-w-0 flex-1 cursor-ew-resize rounded-pill accent-g-accent focus-visible:glass-focus" />
      <PillButton label="Zoom in (hold and drag)" data-space-zoom-in {...step(1)}><Plus /></PillButton>
      <button type="button" onClick={() => onZoom(1)} title="Reset zoom to 100%" aria-label="Reset canvas zoom"
        onKeyDown={e => {
          if (!['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          onZoom(clampZoom((percent + (['ArrowRight', 'ArrowUp'].includes(e.key) ? 1 : -1)) / 100));
        }}
        className="h-7 w-12 rounded-pill text-center tabular-nums text-g-ink hover:text-g-accent focus-visible:glass-focus" data-space-zoom-label>
        {percent}%
      </button>
    </div>
  );
}

export function SpaceHud(props: {
  picker?: ReactNode;
  org: OrgFeed;
  baseUrl: string;
  zoom: number;
  cards: number;
  columns: boolean;
  onColumns(): void;
  stackOpen: boolean;
  onStack(): void;
  onZoom(scale: number): void;
  onArrange(): void;
  onFit(): void;
}) {
  const { org, zoom, onZoom } = props;
  // Honest: "Live" only while the last read from FounderOS worked.
  const tone = org.data && !org.error ? 'ok' : org.error ? 'err' : undefined;
  const word = org.data && !org.error ? 'Live' : org.error ? (org.data ? 'Stale' : 'Offline') : 'Connecting';
  const detail = org.error
    ? `${org.error.message} (tried ${timeOfDay(org.error.fetchedAt)})`
    : org.data
      ? `FounderOS answered at ${timeOfDay(org.data.fetchedAt)} in ${org.data.ms} ms`
      : 'Reading from FounderOS…';

  return (
    <div data-space-ui className="pointer-events-none absolute start-[4rem] end-4 top-3 z-20 flex items-center justify-end gap-2">
      <div className={cn(PILL, 'pointer-events-auto me-auto min-w-0 gap-2 px-3.5 @max-[685px]/canvas:hidden')}
        data-glass="float" data-space-status={word.toLowerCase()} title={`${word} · ${hostOf(props.baseUrl)} · ${detail}`}>
        <span className="dot" data-tone={tone} />
        {props.picker ?? <span className="truncate font-medium">{props.columns ? 'Stack' : 'Canvas'}</span>}
        <span className="truncate text-g-muted">{props.cards} {props.columns ? 'terminal' : 'card'}{props.cards === 1 ? '' : 's'}</span>
      </div>
      <div className={cn(PILL, 'pointer-events-auto flex-none')} data-glass="float" data-space-controls>
        <ZoomControl zoom={zoom} onZoom={onZoom} />
        <span className="mx-1 h-4 w-px bg-g-line" />
        {!props.columns && (
          <PillButton label="Line the cards up in rows" wide onClick={props.onArrange} disabled={props.cards === 0} data-space-arrange>
            <LayoutGrid /> <span className="@max-[610px]/canvas:hidden">Arrange</span>
          </PillButton>
        )}
        <PillButton label={props.columns ? 'Restore freeform canvas (⇧Esc)' : 'Stack terminals side by side on the canvas'}
          wide onClick={props.onColumns} aria-pressed={props.columns} data-stack-canvas>
          <Columns3 /> {props.columns ? 'Unstack' : 'Stack'}
        </PillButton>
        <PillButton label="Fit every card in view" wide onClick={props.onFit} disabled={props.cards === 0} data-space-fit>
          Fit
        </PillButton>
        <span className="mx-1 h-4 w-px bg-g-line" />
        <PillButton label={props.stackOpen ? 'Back to canvas (⇧Esc)' : 'Side pane for up to three terminals (⌘⇧S)'}
          onClick={props.onStack} aria-pressed={props.stackOpen} data-toggle-stack>
          <PanelRight />
        </PillButton>
      </div>
    </div>
  );
}
