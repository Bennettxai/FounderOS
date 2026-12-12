import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

/** Keeps a ratio with CSS aspect-ratio (SPEC §13.31). Server-safe. */
function AspectRatio({ ratio = 16 / 9, className, style, ...props }: React.ComponentProps<'div'> & { ratio?: number }) {
  return <div data-slot="aspect-ratio" className={cn('relative w-full overflow-hidden [&>img]:size-full [&>img]:object-cover [&>video]:size-full [&>video]:object-cover', className)} style={{ aspectRatio: String(ratio), ...style }} {...props} />;
}

export { AspectRatio };
