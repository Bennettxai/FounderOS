'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { DayPicker, type DateLibOptions, type DayPickerProps, type Modifiers } from 'react-day-picker';
import { ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Calendar (SPEC §13.24) on react-day-picker 9 for its grid keyboard and
 * screen-reader support. Days stay clear and light on hover; today has an
 * accent hairline; selected is an accent rim and glow (never a fill); a range
 * is a sunk band with lit ends.
 */
export type CalendarProps = DayPickerProps & { className?: string };

/**
 * The day button's name. The visible number comes first so the name contains
 * what is on screen (WCAG 2.5.3). The language comes from the `locale` prop
 * (en-US by default), never the runtime's, so the grid and its names agree and
 * the server and the browser render the same label.
 */
const dayLabel = (date: Date, mods: Modifiers, options?: DateLibOptions) => {
  const long = new Intl.DateTimeFormat(options?.locale?.code ?? 'en-US', { weekday: 'long', month: 'long', year: 'numeric', timeZone: options?.timeZone });
  return `${date.getDate()}, ${long.format(date)}${mods.today ? ', today' : ''}${mods.selected ? ', selected' : ''}`;
};

function Calendar({ className, classNames, showOutsideDays = true, labels, ...props }: CalendarProps) {
  return (
    <DayPicker
      data-slot="calendar"
      showOutsideDays={showOutsideDays}
      labels={{ labelDayButton: dayLabel, labelNav: () => 'Month navigation', ...labels }}
      className={cn('w-fit select-none text-g-ink', className)}
      classNames={{
        root: 'relative',
        months: 'relative flex flex-col gap-6 sm:flex-row',
        month: 'flex flex-col gap-3',
        month_caption: 'flex h-8 items-center justify-center px-9',
        caption_label: 'inline-flex items-center gap-1 text-[13.5px] font-medium text-g-ink',
        dropdowns: 'flex items-center gap-2 text-[13px]',
        dropdown: 'glass-sunk absolute inset-0 cursor-pointer appearance-none rounded-input opacity-0',
        nav: 'absolute inset-x-0 top-0 flex h-8 items-center justify-between',
        button_previous:
          'inline-flex size-8 items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus disabled:opacity-40',
        button_next:
          'inline-flex size-8 items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus disabled:opacity-40',
        month_grid: 'border-collapse',
        weekdays: '',
        weekday: 'size-9 pb-1 text-center text-faint font-normal uppercase tracking-wider text-g-muted',
        week: '',
        day: 'group/day relative size-9 p-0 text-center',
        day_button:
          'relative z-[1] inline-flex size-9 items-center justify-center rounded-input text-[13px] tabular-nums text-g-ink outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus disabled:pointer-events-none',
        today: '[&>button]:text-g-accent-ink [&>button]:shadow-[inset_0_0_0_1px_rgba(var(--g-accent-rgb),0.4)]',
        selected:
          '[&>button]:bg-g-card-2 [&>button]:bg-[image:var(--gl-convex)] [&>button]:text-g-ink [&>button]:shadow-[var(--g-shadow-sm),inset_0_0_0_1px_rgba(var(--g-accent-rgb),0.55),0_0_16px_-4px_var(--gl-glow)]',
        range_start: 'rounded-s-input bg-[var(--g-well)]',
        range_middle: 'bg-[var(--g-well)] [&>button]:!bg-transparent [&>button]:!bg-none [&>button]:!shadow-none [&>button]:rounded-none',
        range_end: 'rounded-e-input bg-[var(--g-well)]',
        outside: '[&>button]:text-g-muted',
        disabled: '[&>button]:opacity-40',
        hidden: 'invisible',
        chevron: 'size-4',
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation, className: c }) =>
          orientation === 'left' ? <ChevronLeft className={cn('size-4', c)} /> : orientation === 'right' ? <ChevronRight className={cn('size-4', c)} /> : <ChevronDown className={cn('size-3.5', c)} />,
      }}
      {...props}
    />
  );
}

export { Calendar };
