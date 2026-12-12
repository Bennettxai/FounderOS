import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

const SIZE = { xs: 'size-3 border-[1.5px]', sm: 'size-4 border-2', md: 'size-5 border-2', lg: 'size-7 border-[2.5px]' } as const;

const TONE = {
  accent: 'border-[rgba(var(--g-accent-rgb),0.24)] border-t-g-accent [filter:drop-shadow(0_0_4px_var(--gl-glow))]',
  neutral: 'border-g-line border-t-g-muted',
  ok: 'border-[color:color-mix(in_srgb,var(--g-ok)_24%,transparent)] border-t-g-ok [filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-ok)_60%,transparent))]',
  warn: 'border-[color:color-mix(in_srgb,var(--g-warn)_24%,transparent)] border-t-g-warn [filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-warn)_60%,transparent))]',
  err: 'border-[color:color-mix(in_srgb,var(--g-err)_24%,transparent)] border-t-g-err [filter:drop-shadow(0_0_4px_color-mix(in_srgb,var(--g-err)_60%,transparent))]',
} as const;

export type SpinnerProps = React.ComponentProps<'span'> & { size?: keyof typeof SIZE; tone?: keyof typeof TONE; label?: string };

/** The orbit: an accent arc lit by its glow (SPEC §13.4). A static ring under reduced motion. */
function Spinner({ className, size = 'sm', tone = 'accent', label = 'Loading', ...props }: SpinnerProps) {
  return (
    <span data-slot="spinner" role="status" aria-label={label} className={cn('inline-flex', className)} {...props}>
      <span
        aria-hidden
        className={cn(
          'glass-orbit block rounded-full',
          TONE[tone],
          SIZE[size],
        )}
      />
    </span>
  );
}

export { Spinner };
