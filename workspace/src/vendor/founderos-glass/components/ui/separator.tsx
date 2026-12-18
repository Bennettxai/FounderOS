'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Separator as BaseSeparator } from '@base-ui/react/separator';
import { cn } from '@/lib/utils';

/**
 * A groove: a hairline with a highlight beside it (SPEC §13.2). Decorative by
 * default (hidden from screen readers); `decorative={false}` makes it a real
 * separator for content that needs the boundary announced.
 */
function Separator({ className, orientation = 'horizontal', decorative = true, ...props }: React.ComponentProps<typeof BaseSeparator> & { decorative?: boolean }) {
  return (
    <BaseSeparator
      data-slot="separator"
      orientation={orientation}
      {...(decorative ? { role: 'none', 'aria-orientation': undefined } : null)}
      className={cn(
        'shrink-0 bg-g-line',
        orientation === 'horizontal' ? 'h-px w-full shadow-[0_1px_0_var(--gl-highlight)]' : 'h-full w-px self-stretch shadow-[1px_0_0_var(--gl-highlight)]',
        className,
      )}
      {...props}
    />
  );
}

export { Separator };
