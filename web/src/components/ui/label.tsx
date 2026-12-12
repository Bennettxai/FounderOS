import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

export type LabelProps = React.ComponentProps<'label'> & { required?: boolean };

/** A form label (SPEC §13.1). Inside a Field, use FieldLabel instead. */
function Label({ className, required, children, ...props }: LabelProps) {
  return (
    <label
      data-slot="label"
      className={cn('inline-flex select-none items-center gap-1 text-[12.5px] font-medium text-g-muted peer-disabled:opacity-45', className)}
      {...props}
    >
      {children}
      {required ? (
        <span className="text-g-dim">
          <span aria-hidden>*</span>
          <span className="sr-only">(required)</span>
        </span>
      ) : null}
    </label>
  );
}

export { Label };
