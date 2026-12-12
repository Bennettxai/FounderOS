'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import { cn } from '@/lib/utils';
import { useIndicator } from '@/hooks/use-indicator';

type Variant = 'segmented' | 'chips';
type Size = 'sm' | 'md' | 'compact';
const Ctx = React.createContext<{ variant: Variant; size: Size }>({ variant: 'segmented', size: 'md' });

export type ToggleGroupProps = React.ComponentProps<typeof BaseToggleGroup> & { variant?: Variant; size?: Size };

/**
 * Toggle Group (SPEC §12.10). `segmented`: a sunk track; the chosen option is a
 * convex face that slides between options (Nav Flip). `chips`: convex chips;
 * pressed ones glow.
 */
function ToggleGroup({ className, variant = 'segmented', size = 'md', children, value, defaultValue, onValueChange, multiple, ...props }: ToggleGroupProps) {
  const [inner, setInner] = React.useState(defaultValue ?? []);
  const current = value ?? inner;
  const ref = useIndicator<HTMLDivElement>('[data-pressed]', [JSON.stringify(current)]);
  const slide = variant === 'segmented' && !multiple;
  return (
    <Ctx.Provider value={{ variant, size }}>
      <BaseToggleGroup
        ref={ref}
        data-slot="toggle-group"
        data-variant={variant}
        value={current}
        multiple={multiple}
        onValueChange={(v, d) => {
          if (value === undefined) setInner(v);
          onValueChange?.(v, d);
        }}
        className={cn(
          'relative inline-flex items-center',
          variant === 'segmented' ? 'glass-track gap-0.5 rounded-pill p-[3px]' : 'flex-wrap gap-2',
          className,
        )}
        {...props}
      >
        {slide ? (
          <span
            aria-hidden
            data-slot="toggle-group-indicator"
            className={cn(
              'pointer-events-none absolute start-0 top-0 rounded-pill bg-g-card-2 bg-[image:var(--gl-convex)] opacity-0 [[data-indicator]>&]:opacity-100',
              'shadow-[var(--g-shadow-sm),inset_0_-1px_0_rgba(var(--g-accent-rgb),0.7),0_4px_14px_-6px_var(--gl-glow)]',
              'h-[var(--active-tab-height)] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] translate-y-[var(--active-tab-top)]',
              'transition-[translate,width] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]',
            )}
          />
        ) : null}
        {children}
      </BaseToggleGroup>
    </Ctx.Provider>
  );
}

const SIZE: Record<Size, string> = { sm: 'h-7 px-3 text-cap', md: 'h-8 px-3.5 text-[12.5px]', compact: 'h-6 px-2.5 text-faint' };

export type ToggleGroupItemProps = React.ComponentProps<typeof BaseToggle> & { count?: number };

function ToggleGroupItem({ className, count, children, ...props }: ToggleGroupItemProps) {
  const { variant, size } = React.useContext(Ctx);
  return (
    <BaseToggle
      data-slot="toggle-group-item"
      className={cn(
        'relative z-[1] inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-pill font-[inherit] outline-none glass-transition focus-visible:glass-focus',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 [&_svg]:size-3.5',
        SIZE[size],
        variant === 'segmented'
          ? 'text-g-muted hover:text-g-ink data-[pressed]:text-g-ink'
          : 'glass-convex bg-g-card-2 text-g-muted hover:glass-hl hover:text-g-ink data-[pressed]:glass-on data-[pressed]:text-g-ink',
        className,
      )}
      {...props}
    >
      {children}
      {count !== undefined ? <span className="rounded-pill bg-g-well px-1.5 text-faint tabular-nums text-g-muted">{count}</span> : null}
    </BaseToggle>
  );
}

export { ToggleGroup, ToggleGroupItem };
