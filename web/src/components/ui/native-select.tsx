import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export type NativeSelectProps = Omit<React.ComponentProps<'select'>, 'size'> & { size?: 'sm' | 'md' | 'lg'; invalid?: boolean };

/** The OS's own select in a sunk well (SPEC §12.7). */
function NativeSelect({ className, size = 'md', invalid, children, ...props }: NativeSelectProps) {
  return (
    <div data-slot="native-select-wrapper" className={cn('relative inline-flex w-full min-w-0', className)}>
      <select
        data-slot="native-select"
        aria-invalid={invalid || props['aria-invalid'] || undefined}
        className={cn(
          'glass-sunk glass-transition w-full appearance-none rounded-input border-0 pe-9 font-[inherit] text-g-ink outline-none',
          'focus-visible:glass-sunk-focus disabled:cursor-not-allowed disabled:opacity-45 aria-[invalid=true]:glass-sunk-invalid',
          size === 'sm' ? 'h-8 ps-2.5 text-[12.5px]' : size === 'lg' ? 'h-11 ps-4 text-[15px]' : 'h-9 ps-3 text-body',
          '[&>option]:bg-g-layer-2 [&>option]:text-g-ink',
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-g-muted" />
    </div>
  );
}

export { NativeSelect };
