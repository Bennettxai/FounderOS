import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

/**
 * The page ground: a fixed full-viewport layer under everything, lit by faint
 * accent pools (and a dot grid on the Dots ground) so the frost has light to bend.
 * Render it once, at the root. Never transform or fade it, or any ancestor of it (R7).
 */
export function Ground({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="ground" aria-hidden className={cn('glass-ground', className)} {...props} />;
}
