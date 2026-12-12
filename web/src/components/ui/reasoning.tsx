'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Collapsible as BaseCollapsible } from '@base-ui/react/collapsible';
import { Brain, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export type ReasoningProps = Omit<React.ComponentProps<'div'>, 'title'> & {
  /** True while the model is still thinking. */
  streaming?: boolean;
  /** Seconds spent thinking, shown once done. */
  duration?: number | null;
  defaultOpen?: boolean;
};

/**
 * Reasoning (SPEC §14.5): opens on its own while the model thinks (the label
 * sweeps), then closes to "Thought for n s" when the answer starts.
 */
function Reasoning({ streaming = false, duration, defaultOpen, className, children, ...props }: ReasoningProps) {
  const [open, setOpen] = React.useState(defaultOpen ?? streaming);
  const was = React.useRef(streaming);
  React.useEffect(() => {
    if (streaming && !was.current) setOpen(true);
    if (!streaming && was.current) setOpen(false);
    was.current = streaming;
  }, [streaming]);
  const label = streaming ? 'Thinking' : duration != null ? `Thought for ${Math.max(1, Math.round(duration))} s` : 'Thought';
  return (
    <div data-slot="reasoning" data-streaming={streaming ? '' : undefined} className={cn('w-full text-[13px]', className)} {...props}>
      <BaseCollapsible.Root open={open} onOpenChange={setOpen}>
        <BaseCollapsible.Trigger className="group/rs inline-flex items-center gap-1.5 rounded-input py-1 text-g-muted outline-none glass-transition hover:text-g-ink focus-visible:glass-focus">
          <Brain aria-hidden className="size-3.5" />
          <span className={cn(streaming && 'glass-sweep-text')}>{label}</span>
          <ChevronDown aria-hidden className="size-3.5 transition-[rotate] duration-[var(--dur-overlay)] group-data-[panel-open]/rs:rotate-180" />
        </BaseCollapsible.Trigger>
        <BaseCollapsible.Panel className="glass-collapse">
          <div className="mt-1 border-s-2 border-g-line ps-3 text-g-muted [&_p]:m-0 [&_p+p]:mt-2">{children}</div>
        </BaseCollapsible.Panel>
      </BaseCollapsible.Root>
    </div>
  );
}

export { Reasoning };
