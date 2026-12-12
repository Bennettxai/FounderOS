'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group';
import { Radio as BaseRadio } from '@base-ui/react/radio';
import { cn } from '@/lib/utils';

type Variant = 'default' | 'cards';
const VariantContext = React.createContext<Variant>('default');
/** A disabled group, so each item's label or card can dim itself (no :has(), L-W08-1). */
const GroupDisabledContext = React.createContext(false);

function RadioGroup({ className, variant = 'default', orientation = 'vertical', ...props }: React.ComponentProps<typeof BaseRadioGroup> & { variant?: Variant; orientation?: 'vertical' | 'horizontal' }) {
  return (
    <VariantContext.Provider value={variant}>
      <GroupDisabledContext.Provider value={Boolean(props.disabled)}>
        <BaseRadioGroup
          data-slot="radio-group"
          data-variant={variant}
          className={cn('flex gap-2.5', orientation === 'vertical' ? 'flex-col' : 'flex-row flex-wrap', variant === 'cards' && 'gap-3', className)}
          {...props}
        />
      </GroupDisabledContext.Provider>
    </VariantContext.Provider>
  );
}

export type RadioGroupItemProps = React.ComponentProps<typeof BaseRadio.Root> & {
  /** Label beside the radio (default) or the card's content (cards). */
  children?: React.ReactNode;
  description?: React.ReactNode;
};

/** A sunk ring; checked shows an accent dot with a glow and an accent rim (SPEC §13.14). */
function RadioGroupItem({ className, children, description, ...props }: RadioGroupItemProps) {
  const variant = React.useContext(VariantContext);
  const groupDisabled = React.useContext(GroupDisabledContext);
  const disabled = Boolean(props.disabled) || groupDisabled;
  const dot = (
    <BaseRadio.Root
      data-slot="radio-group-item"
      className={cn(
        'glass-track glass-transition relative inline-flex size-4 flex-none items-center justify-center rounded-full outline-none',
        'focus-visible:glass-focus data-[checked]:[--gl-track-glow:inset_0_0_0_1px_rgba(var(--g-accent-rgb),0.55),0_0_12px_-2px_var(--gl-glow)]',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45',
        variant === 'cards' && 'absolute end-4 top-4',
        variant === 'default' && !children && className,
      )}
      {...props}
    >
      <BaseRadio.Indicator
        data-slot="radio-group-indicator"
        className="block size-2 rounded-full bg-g-accent shadow-[0_0_6px_var(--gl-glow)] [animation:gl-pop_var(--dur-overlay)_var(--ease-spring)]"
      />
    </BaseRadio.Root>
  );
  if (variant === 'cards') {
    return (
      <label
        data-slot="radio-group-card"
        data-disabled={disabled ? '' : undefined}
        className={cn(
          'glass-face glass-raised glass-transition relative flex min-w-0 cursor-pointer flex-col gap-1 rounded-nested p-4 pe-10 text-body text-g-ink',
          // disabled dims the light and the contents, never the face itself (R13)
          'hover:[--gl-rim-a:22%] has-[[data-checked]]:glass-face-on data-[disabled]:cursor-not-allowed data-[disabled]:glass-dimmed',
          className,
        )}
      >
        {dot}
        {children}
        {description ? <span className="text-cap text-g-muted">{description}</span> : null}
      </label>
    );
  }
  if (!children) return dot;
  return (
    <label data-slot="radio-group-label" data-disabled={disabled ? '' : undefined} className={cn('inline-flex cursor-pointer select-none items-start gap-2.5 text-body text-g-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45', className)}>
      <span className="mt-0.5 inline-flex">{dot}</span>
      <span className="flex flex-col gap-0.5">
        {children}
        {description ? <span className="text-cap text-g-muted">{description}</span> : null}
      </span>
    </label>
  );
}

export { RadioGroup, RadioGroupItem };
