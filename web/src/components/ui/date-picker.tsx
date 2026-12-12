'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import type { DateRange } from 'react-day-picker';
import { CalendarDays } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

const TRIGGER =
  'glass-sunk glass-transition inline-flex h-9 w-full min-w-0 items-center gap-2 rounded-input px-3 text-start font-[inherit] text-body text-g-ink outline-none focus-visible:glass-sunk-focus data-[popup-open]:glass-sunk-focus aria-[invalid=true]:glass-sunk-invalid';

export function formatDate(d: Date | undefined, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }, locale?: string): string {
  return d && !Number.isNaN(d.getTime()) ? new Intl.DateTimeFormat(locale, opts).format(d) : '';
}

/** The time a new date gets when `withTime` is on and nothing was picked yet. */
const DEFAULT_TIME = '09:00';
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Apply an `<input type="time">` value ("HH:MM") to a date. Returns null for an empty or
 * malformed value (the field was cleared), so the caller keeps the current date.
 */
export function withTimeOfDay(base: Date, hhmm: string): Date | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  if (!m) return null;
  const d = new Date(base);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

const COARSE = '(pointer: coarse)';
const subscribeCoarse = (on: () => void) => {
  const mq = window.matchMedia?.(COARSE);
  mq?.addEventListener('change', on);
  return () => mq?.removeEventListener('change', on);
};
/** Touch devices (coarse pointer), read after mount so the server and first client render agree. */
function useCoarsePointer(): boolean {
  return React.useSyncExternalStore(subscribeCoarse, () => Boolean(window.matchMedia?.(COARSE).matches), () => false);
}

function toInputValue(d: Date | undefined, withTime: boolean): string {
  if (!d || Number.isNaN(d.getTime())) return '';
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${day}T${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}

function fromInputValue(v: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(v);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)) : undefined;
}

export type DatePickerProps = {
  value?: Date;
  onValueChange?: (d: Date | undefined) => void;
  placeholder?: string;
  format?: Intl.DateTimeFormatOptions;
  /** Adds a time field under the calendar. */
  withTime?: boolean;
  invalid?: boolean;
  disabled?: boolean;
  /** On touch devices, use the platform's own date (or date and time) input instead of the popover. */
  native?: boolean;
  'aria-label'?: string;
  className?: string;
  calendarProps?: Omit<React.ComponentProps<typeof Calendar>, 'mode' | 'selected' | 'onSelect'>;
};

/** One date: a sunk trigger and a float-glass calendar (SPEC §13.25). */
function DatePicker({ value, onValueChange, placeholder = 'Pick a date', format, withTime, native, invalid, disabled, 'aria-label': ariaLabel, className, calendarProps }: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  const coarse = useCoarsePointer();
  const valid = value && !Number.isNaN(value.getTime()) ? value : undefined;
  const time = valid ? `${pad(valid.getHours())}:${pad(valid.getMinutes())}` : DEFAULT_TIME;
  const fmt = format ?? (withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
  if (native && coarse) {
    return (
      <input
        type={withTime ? 'datetime-local' : 'date'}
        value={toInputValue(valid, Boolean(withTime))}
        onChange={(e) => onValueChange?.(fromInputValue(e.target.value))}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-label={ariaLabel}
        className={cn(TRIGGER, disabled && 'opacity-45', className)}
      />
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger disabled={disabled} aria-invalid={invalid || undefined} className={cn(TRIGGER, disabled && 'opacity-45', className)}>
        <CalendarDays aria-hidden className="size-4 flex-none text-g-muted" />
        {ariaLabel ? <span className="sr-only">{ariaLabel}: </span> : null}
        <span className={cn('truncate', !valid && 'text-g-muted')}>{valid ? formatDate(valid, fmt) : placeholder}</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-3">
        <Calendar
          mode="single"
          selected={valid}
          defaultMonth={valid}
          onSelect={(d) => {
            // keep the time the field shows (the current value's, or the default for a first pick)
            onValueChange?.(d && withTime ? (withTimeOfDay(d, time) ?? d) : d);
            if (!withTime) setOpen(false);
          }}
          {...calendarProps}
        />
        {withTime ? (
          <label className="mt-2 flex items-center justify-between gap-3 px-1 text-cap text-g-muted">
            Time
            <input
              type="time"
              value={time}
              onChange={(e) => {
                // a cleared or half-typed field keeps the current date and time
                const d = withTimeOfDay(valid ?? new Date(), e.target.value);
                if (d) onValueChange?.(d);
              }}
              className="glass-sunk h-8 rounded-input px-2 font-[inherit] text-body tabular-nums text-g-ink outline-none focus-visible:glass-sunk-focus"
            />
          </label>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export type DateRangePickerProps = {
  value?: DateRange;
  onValueChange?: (r: DateRange | undefined) => void;
  presets?: { label: string; range: () => DateRange }[];
  placeholder?: string;
  /** Trigger text for each end (Intl options). */
  format?: Intl.DateTimeFormatOptions;
  numberOfMonths?: number;
  'aria-label'?: string;
  className?: string;
};

/** A range with optional presets beside the calendar. */
function DateRangePicker({ value, onValueChange, presets, placeholder = 'Pick a range', format, numberOfMonths = 2, 'aria-label': ariaLabel, className }: DateRangePickerProps) {
  const label = value?.from ? (value.to ? `${formatDate(value.from, format)} – ${formatDate(value.to, format)}` : formatDate(value.from, format)) : placeholder;
  return (
    <Popover>
      <PopoverTrigger className={cn(TRIGGER, className)}>
        <CalendarDays aria-hidden className="size-4 flex-none text-g-muted" />
        {ariaLabel ? <span className="sr-only">{ariaLabel}: </span> : null}
        <span className={cn('truncate', !value?.from && 'text-g-muted')}>{label}</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-auto gap-3 p-3">
        {presets?.length ? (
          <div className="flex flex-col gap-0.5 pe-3 shadow-[inset_-1px_0_0_var(--g-line)]">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => onValueChange?.(p.range())}
                className="rounded-input px-2.5 py-1.5 text-start text-[13px] text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus"
              >
                {p.label}
              </button>
            ))}
          </div>
        ) : null}
        <Calendar mode="range" selected={value} defaultMonth={value?.from} onSelect={onValueChange} numberOfMonths={numberOfMonths} />
      </PopoverContent>
    </Popover>
  );
}

export { DatePicker, DateRangePicker };
