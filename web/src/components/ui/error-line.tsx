import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export type ErrorLineProps = React.ComponentProps<'p'> & {
  align?: 'center' | 'start';
  /** Announce it (role="alert") when it appears after an action. */
  live?: boolean;
  /** A retry control placed after the message. */
  action?: React.ReactNode;
};

/** An inline error in the err tone with a stroke icon (SPEC §14.1.13). */
function ErrorLine({ className, align = 'start', live, action, children, ...props }: ErrorLineProps) {
  return (
    <p
      data-slot="error-line"
      role={live ? 'alert' : undefined}
      className={cn('m-0 flex items-center gap-2 text-[12.5px] text-g-err', align === 'center' ? 'justify-center py-3 text-center' : 'justify-start py-1', className)}
      {...props}
    >
      <AlertCircle aria-hidden className="size-3.5 flex-none" />
      <span className="min-w-0">{children}</span>
      {action}
    </p>
  );
}

export { ErrorLine };
