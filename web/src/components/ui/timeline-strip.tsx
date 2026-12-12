'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useInView } from '@/hooks/use-in-view';

const TONE = {
  accent: 'bg-g-accent shadow-[0_0_6px_var(--gl-glow)]',
  ok: 'bg-g-ok',
  warn: 'bg-g-warn',
  err: 'bg-g-err',
  muted: 'bg-g-dim',
} as const;
export type TimelineTone = keyof typeof TONE;
export type TimelineSegment = { id?: string; start: number; end: number; tone?: TimelineTone; label: string; live?: boolean };
export type TimelineMarker = { id: string; at: number; tone?: TimelineTone; label: string };

export type TimelineStripProps = {
  /** Accessible name. */
  label: string;
  /** The length of the axis, in the same unit as start/end/at (seconds, ms, steps). */
  duration: number;
  /** Spans along the axis: phases, steps, takes. */
  segments?: TimelineSegment[];
  /** Points along the axis: notes, errors, cues. New ones pop in. */
  markers?: TimelineMarker[];
  onMarkerClick?: (marker: TimelineMarker) => void;
  /** The playhead, in the axis unit. */
  value?: number;
  /** Click or drag on the strip to seek. */
  onSeek?: (at: number) => void;
  formatValue?: (v: number) => string;
  height?: number;
  className?: string;
};

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * Timeline Strip (SPEC §14.2.13): segments and markers on a time axis, with an
 * optional playhead. Used for render phases, take ranges and note dots on a
 * player's seek bar. Segments grow on first view; markers are focusable when
 * clickable.
 */
function TimelineStrip({ label, duration, segments = [], markers = [], onMarkerClick, value, onSeek, formatValue = formatClock, height = 14, className }: TimelineStripProps) {
  const [ref, inView] = useInView<HTMLDivElement>();
  const track = React.useRef<HTMLDivElement | null>(null);
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / Math.max(duration, 1e-9)) * 100))}%`;
  const seekAt = (clientX: number) => {
    const el = track.current;
    if (!el || !onSeek) return;
    const r = el.getBoundingClientRect();
    onSeek(Math.max(0, Math.min(duration, ((clientX - r.left) / r.width) * duration)));
  };
  return (
    <div data-slot="timeline-strip" ref={ref} className={cn('relative w-full', className)} style={{ height: Math.max(height, 14) }}>
      <div
        ref={track}
        role={onSeek ? 'slider' : 'img'}
        aria-label={label}
        aria-valuemin={onSeek ? 0 : undefined}
        aria-valuemax={onSeek ? duration : undefined}
        aria-valuenow={onSeek ? (value ?? 0) : undefined}
        aria-valuetext={onSeek && value != null ? formatValue(value) : undefined}
        tabIndex={onSeek ? 0 : undefined}
        onPointerDown={(e) => {
          if (!onSeek) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          seekAt(e.clientX);
        }}
        onPointerMove={(e) => {
          if (onSeek && e.buttons === 1) seekAt(e.clientX);
        }}
        onKeyDown={(e) => {
          if (!onSeek) return;
          const step = duration / 100;
          if (e.key === 'ArrowRight') onSeek(Math.min(duration, (value ?? 0) + step));
          else if (e.key === 'ArrowLeft') onSeek(Math.max(0, (value ?? 0) - step));
          else if (e.key === 'Home') onSeek(0);
          else if (e.key === 'End') onSeek(duration);
          else return;
          e.preventDefault();
        }}
        className={cn('glass-track absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-pill outline-none focus-visible:glass-focus', onSeek && 'cursor-pointer')}
      >
        {segments.map((s, i) => (
          // the outer span grows; the inner fill carries the tone and the breathe, so the two animations never collide
          <span
            key={s.id ?? i}
            title={s.label}
            className={cn('absolute inset-y-0 rounded-pill', inView ? 'glass-grow-x' : 'scale-x-0')}
            style={{ left: pct(s.start), width: `calc(${pct(s.end - s.start)} - 2px)`, ['--i' as string]: i }}
          >
            <span className={cn('block size-full rounded-[inherit]', TONE[s.tone ?? 'accent'], s.live && 'glass-breathe-3')} />
          </span>
        ))}
        {value != null ? (
          <span aria-hidden className="pointer-events-none absolute top-1/2 h-3.5 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-pill bg-g-ink shadow-[0_0_0_2px_var(--g-bg)]" style={{ left: pct(value) }} />
        ) : null}
      </div>
      {markers.map((m) => {
        const cls = cn('absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-[var(--g-bg)] [animation:gl-pop_var(--dur-overlay)_var(--ease-spring)]', TONE[m.tone ?? 'accent']);
        return onMarkerClick ? (
          <button
            key={m.id}
            type="button"
            aria-label={`${m.label} at ${formatValue(m.at)}`}
            title={`${formatValue(m.at)} · ${m.label}`}
            onClick={() => onMarkerClick(m)}
            // the dot is 10 px; the ::after pads the hit area to 24 px (SPEC §9.6)
            className={cn(cls, 'outline-none after:absolute after:-inset-[7px] after:rounded-full hover:scale-125 focus-visible:glass-focus')}
            style={{ left: pct(m.at) }}
          />
        ) : (
          <span key={m.id} title={`${formatValue(m.at)} · ${m.label}`} className={cls} style={{ left: pct(m.at) }} />
        );
      })}
    </div>
  );
}

export { TimelineStrip };
