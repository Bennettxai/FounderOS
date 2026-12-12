'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Slider as BaseSlider } from '@base-ui/react/slider';
import { cn } from '@/lib/utils';

export type SliderProps = React.ComponentProps<typeof BaseSlider.Root> & {
  /** Marks under the track: values, or { value, label }. */
  marks?: (number | { value: number; label: string })[];
  /** Show the value in a bubble: on hover, while dragging, or always. */
  showValue?: 'hover' | 'drag' | 'always' | false;
  formatValue?: (v: number) => string;
  'aria-label'?: string;
};

/** A sunk track, a glowing range and convex thumbs (SPEC §13.15). */
function Slider({ className, marks, showValue = false, formatValue = (v) => String(v), min = 0, max = 100, 'aria-label': ariaLabel, ...props }: SliderProps) {
  const values = (props.value ?? props.defaultValue ?? [min]) as number | number[];
  const count = Array.isArray(values) ? values.length : 1;
  return (
    <BaseSlider.Root data-slot="slider" min={min} max={max} className={cn('flex w-full touch-none select-none flex-col gap-1.5 data-[orientation=vertical]:h-full data-[orientation=vertical]:w-auto', className)} {...props}>
      <BaseSlider.Control className="relative flex h-5 w-full items-center data-[orientation=vertical]:h-full data-[orientation=vertical]:w-5 data-[orientation=vertical]:flex-col">
        <BaseSlider.Track className="glass-track relative h-1.5 w-full rounded-pill data-[orientation=vertical]:h-full data-[orientation=vertical]:w-1.5">
          <BaseSlider.Indicator data-slot="slider-range" className="rounded-pill bg-g-accent shadow-[0_0_10px_var(--gl-glow)]" />
          {Array.from({ length: count }, (_, i) => (
            <BaseSlider.Thumb
              key={i}
              index={count > 1 ? i : undefined}
              aria-label={count > 1 ? `${ariaLabel ?? 'Value'} ${i === 0 ? 'start' : 'end'}` : ariaLabel}
              getAriaValueText={(_f, v) => formatValue(v)}
              // glass-lint-allow focus: the thumb's inner input takes focus (has-[:focus-visible])
              className={cn(
                'group/thumb size-4 rounded-full bg-[image:var(--gl-convex)] bg-g-layer-2 shadow-[var(--g-shadow-sm)] outline-none glass-transition',
                'has-[:focus-visible]:glass-focus data-[dragging]:scale-110 data-[disabled]:opacity-45',
              )}
            >
              {showValue ? (
                <BaseSlider.Value
                  className={cn(
                    'glass-layer-2 pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[8px] px-1.5 py-0.5 text-faint tabular-nums text-g-ink transition-opacity duration-[var(--dur-colour)]',
                    showValue === 'always' ? 'opacity-100' : showValue === 'drag' ? 'opacity-0 group-data-[dragging]/thumb:opacity-100' : 'opacity-0 group-hover/thumb:opacity-100 group-data-[dragging]/thumb:opacity-100',
                  )}
                >
                  {(formatted, vs) => formatValue(vs[i] ?? Number(formatted[i]))}
                </BaseSlider.Value>
              ) : null}
            </BaseSlider.Thumb>
          ))}
        </BaseSlider.Track>
      </BaseSlider.Control>
      {marks?.length ? (
        <div aria-hidden className="relative h-4 w-full">
          {marks.map((m) => {
            const v = typeof m === 'number' ? m : m.value;
            const lbl = typeof m === 'number' ? String(m) : m.label;
            return (
              <span key={v} className="absolute -translate-x-1/2 text-faint tabular-nums text-g-muted" style={{ left: `${((v - min) / (max - min)) * 100}%` }}>
                {lbl}
              </span>
            );
          })}
        </div>
      ) : null}
    </BaseSlider.Root>
  );
}

export { Slider };
