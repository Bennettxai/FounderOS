'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { Cloud, Laptop, Monitor, Plus, Server } from 'lucide-react';
import { cn } from '@/lib/utils';

export type DeviceKind = 'laptop' | 'desktop' | 'mini' | 'server' | 'cloud';
export type DeviceTone = 'online' | 'busy' | 'offline' | 'error';

export type DeviceTileProps = Omit<React.ComponentProps<'button'>, 'children'> & {
  name: string;
  /** The state line: "Ready", "Busy", "Offline 2 h". */
  status: string;
  /** Sets the dot; `online` and `busy` light the inner glow. */
  tone: DeviceTone;
  /** The machine's picture (an <img>, an SVG). Without one, a stroke icon for `kind` stands in. */
  picture?: React.ReactNode;
  kind?: DeviceKind;
  selected?: boolean;
  /** The dot breathes three times when the state changes (a job starts). */
  live?: boolean;
};

const ICON: Record<DeviceKind, React.ElementType> = { laptop: Laptop, desktop: Monitor, mini: Server, server: Server, cloud: Cloud };
const DOT: Record<DeviceTone, string> = {
  online: 'bg-g-ok shadow-[0_0_6px_color-mix(in_srgb,var(--g-ok)_60%,transparent)]',
  busy: 'bg-g-warn shadow-[0_0_6px_color-mix(in_srgb,var(--g-warn)_60%,transparent)]',
  offline: 'bg-g-dim',
  error: 'bg-g-err',
};
const TONE_LABEL: Record<DeviceTone, string> = { online: 'online', busy: 'busy', offline: 'offline', error: 'error' };

/**
 * DeviceTile (L-W09-2): a 221 × 60 button for one machine: its picture, name, state line and a status dot. Only
 * while it's online (or busy) does a soft inner glow light the face, in the state's colour. Selected turns the
 * light to the accent; focus shows the ring.
 */
function DeviceTile({ name, status, tone, picture, kind = 'laptop', selected, live, className, ...props }: DeviceTileProps) {
  const Icon = ICON[kind];
  const on = tone === 'online' || tone === 'busy';
  return (
    <button
      type="button"
      data-slot="device-tile"
      data-tone={tone}
      data-selected={selected ? '' : undefined}
      aria-pressed={selected === undefined ? undefined : selected}
      className={cn(
        'glass-face glass-interactive glass-transition relative flex h-[60px] w-[221px] min-w-0 items-center gap-3 rounded-nested px-3 text-start outline-none focus-visible:glass-focus',
        on && tone === 'online' && '[--gl-face-extra:inset_0_0_22px_-8px_color-mix(in_srgb,var(--g-ok)_55%,transparent)]',
        on && tone === 'busy' && '[--gl-face-extra:inset_0_0_22px_-8px_color-mix(in_srgb,var(--g-warn)_55%,transparent)]',
        selected && 'glass-face-on',
        className,
      )}
      {...props}
    >
      <span data-slot="device-picture" aria-hidden className="flex h-10 w-12 flex-none items-center justify-center [&_img]:max-h-full [&_img]:max-w-full [&_img]:object-contain [&_svg]:max-h-full [&_svg]:max-w-full">
        {picture ?? (
          <span className="glass-well flex size-9 items-center justify-center rounded-[10px] text-g-muted">
            <Icon className="size-4" />
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-medium text-g-ink">{name}</span>
        <span className="sr-only">, </span>
        <span className="truncate text-faint text-g-muted">{status}</span>
      </span>
      <span key={live ? status : undefined} aria-hidden data-slot="device-dot" title={TONE_LABEL[tone]} className={cn('size-2 flex-none rounded-full', DOT[tone], live && on && 'glass-breathe-3')} />
    </button>
  );
}

/** The tile for an empty row: "Add a machine". */
function DeviceTileAdd({ label = 'Add a machine', className, ...props }: Omit<React.ComponentProps<'button'>, 'children'> & { label?: string }) {
  return (
    <button
      type="button"
      data-slot="device-tile-add"
      className={cn(
        'glass-transition flex h-[60px] w-[221px] items-center gap-3 rounded-nested px-3 text-start text-[13px] text-g-muted outline-none shadow-[inset_0_0_0_1px_var(--g-line)] [border:1px_dashed_var(--g-line)] hover:text-g-ink focus-visible:glass-focus',
        className,
      )}
      {...props}
    >
      <span aria-hidden className="glass-well flex size-9 items-center justify-center rounded-[10px]">
        <Plus className="size-4" />
      </span>
      {label}
    </button>
  );
}

export { DeviceTile, DeviceTileAdd };
