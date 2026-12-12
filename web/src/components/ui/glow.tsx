import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

const POS = { a: 'left-[12%] right-[12%]', b: 'left-[30%] -right-[6%]', c: '-left-[6%] right-[30%]' } as const;
const TONE = {
  accent: 'bg-[radial-gradient(closest-side,var(--gl-glow),transparent)]',
  ok: 'bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--g-ok)_50%,transparent),transparent)]',
  warn: 'bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--g-warn)_50%,transparent),transparent)]',
  err: 'bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--g-err)_50%,transparent),transparent)]',
} as const;

/**
 * Glow Behind (SPEC §14.3.1): lights a face from behind. The glow is a sibling
 * layer in an isolated wrapper, never a child inside the face's backdrop (R3).
 * The glow is a leaf, so it may fade in and out with `on`.
 */
function Glow({ on = true, tone = 'accent', variant = 'a', className, children, ...props }: React.ComponentProps<'div'> & { on?: boolean; tone?: keyof typeof TONE; variant?: keyof typeof POS }) {
  return (
    <div data-slot="glow-wrap" data-on={on ? '' : undefined} className={cn('relative isolate', className)} {...props}>
      <span
        aria-hidden
        data-slot="glow"
        className={cn(
          'pointer-events-none absolute -bottom-[10%] -z-[1] h-[70%] rounded-[50%] blur-[28px] transition-opacity duration-[var(--dur-overlay)]',
          POS[variant],
          TONE[tone],
          on ? 'opacity-80' : 'opacity-0',
        )}
      />
      {children}
    </div>
  );
}

export { Glow };
