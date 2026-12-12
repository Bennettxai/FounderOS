'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Accordion as BaseAccordion } from '@base-ui/react/accordion';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

type Variant = 'plain' | 'faces';
const Ctx = React.createContext<Variant>('plain');

/** Accordion (SPEC §13.12): rows stay clear; panels open by height; nothing fades. */
function Accordion({ className, variant = 'plain', ...props }: React.ComponentProps<typeof BaseAccordion.Root> & { variant?: Variant }) {
  return (
    <Ctx.Provider value={variant}>
      <BaseAccordion.Root data-slot="accordion" data-variant={variant} className={cn('flex w-full flex-col', variant === 'faces' && 'gap-2', className)} {...props} />
    </Ctx.Provider>
  );
}

function AccordionItem({ className, ...props }: React.ComponentProps<typeof BaseAccordion.Item>) {
  const variant = React.useContext(Ctx);
  return (
    // glass-lint-allow blur: in the faces variant each item is its own card, not a row
    <BaseAccordion.Item
      data-slot="accordion-item"
      className={cn(variant === 'faces' ? 'glass-face glass-raised rounded-nested px-4' : 'shadow-[inset_0_-1px_0_var(--g-line)] last:shadow-none', className)}
      {...props}
    />
  );
}

function AccordionTrigger({ className, children, ...props }: React.ComponentProps<typeof BaseAccordion.Trigger>) {
  return (
    <BaseAccordion.Header className="m-0">
      <BaseAccordion.Trigger
        data-slot="accordion-trigger"
        className={cn(
          'group flex w-full items-center justify-between gap-4 rounded-input py-3.5 text-start text-[13.5px] text-g-ink outline-none glass-transition hover:text-g-ink focus-visible:glass-focus',
          className,
        )}
        {...props}
      >
        {children}
        <ChevronDown aria-hidden className="size-4 flex-none text-g-muted transition-[rotate] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)] group-data-[panel-open]:rotate-180" />
      </BaseAccordion.Trigger>
    </BaseAccordion.Header>
  );
}

function AccordionContent({ className, children, ...props }: React.ComponentProps<typeof BaseAccordion.Panel>) {
  return (
    <BaseAccordion.Panel data-slot="accordion-content" className={cn('glass-collapse text-cap leading-relaxed text-g-muted', className)} {...props}>
      <div className="pb-4 [animation:gl-rise-sm_var(--dur-overlay)_var(--ease-enter)]">{children}</div>
    </BaseAccordion.Panel>
  );
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent };
