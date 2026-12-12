import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { Badge } from '@/components/ui/badge';

/** Marks invented or demo data (R11). Required wherever sample data is shown. */
function SampleBadge({ children = 'Sample', title = 'Invented data for the demo', ...props }: React.ComponentProps<typeof Badge>) {
  return (
    <Badge data-slot="sample-badge" variant="outline" tone="warn" size="xs" title={title} {...props}>
      {children}
    </Badge>
  );
}

export { SampleBadge };
