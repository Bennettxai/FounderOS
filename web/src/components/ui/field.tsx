'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Field as BaseField } from '@base-ui/react/field';
import { Fieldset as BaseFieldset } from '@base-ui/react/fieldset';
import { Form as BaseForm } from '@base-ui/react/form';
import { AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Field (SPEC §12.6): label, control, description and error wired together by
 * Base UI. Errors use the Error Line style and rise into place.
 */
function Field({
  className,
  orientation = 'vertical',
  ...props
}: React.ComponentProps<typeof BaseField.Root> & { orientation?: 'vertical' | 'horizontal' | 'responsive' }) {
  return (
    <BaseField.Root
      data-slot="field"
      data-orientation={orientation}
      className={cn(
        'group/field flex w-full gap-2',
        orientation === 'vertical' && 'flex-col',
        orientation === 'horizontal' && 'flex-row items-center justify-between gap-4 [&>[data-slot=field-content]]:flex-1',
        orientation === 'responsive' && 'flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-4',
        className,
      )}
      {...props}
    />
  );
}

function FieldLabel({ className, required, children, ...props }: React.ComponentProps<typeof BaseField.Label> & { required?: boolean }) {
  return (
    <BaseField.Label data-slot="field-label" className={cn('inline-flex items-center gap-1 text-[12.5px] font-medium text-g-muted group-data-[disabled]/field:opacity-45', className)} {...props}>
      {children}
      {required ? (
        <span className="text-g-dim">
          <span aria-hidden>*</span>
          <span className="sr-only">(required)</span>
        </span>
      ) : null}
    </BaseField.Label>
  );
}

function FieldControl(props: React.ComponentProps<typeof BaseField.Control>) {
  return <BaseField.Control data-slot="field-control" {...props} />;
}

function FieldDescription({ className, ...props }: React.ComponentProps<typeof BaseField.Description>) {
  return <BaseField.Description data-slot="field-description" className={cn('m-0 text-cap text-g-muted', className)} {...props} />;
}

function FieldError({ className, children, ...props }: React.ComponentProps<typeof BaseField.Error>) {
  return (
    <BaseField.Error
      data-slot="field-error"
      className={cn('m-0 flex items-center gap-1.5 text-[12.5px] text-g-err [animation:gl-rise-sm_var(--dur-overlay)_var(--ease-enter)]', className)}
      {...props}
    >
      <AlertCircle aria-hidden className="size-3.5 flex-none" />
      {children}
    </BaseField.Error>
  );
}

function FieldContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-content" className={cn('flex min-w-0 flex-col gap-1', className)} {...props} />;
}

function FieldTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-title" className={cn('text-body text-g-ink', className)} {...props} />;
}

function FieldGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-group" className={cn('flex w-full flex-col gap-5', className)} {...props} />;
}

function FieldSet({ className, ...props }: React.ComponentProps<typeof BaseFieldset.Root>) {
  return <BaseFieldset.Root data-slot="field-set" className={cn('m-0 flex min-w-0 flex-col gap-4 border-0 p-0', className)} {...props} />;
}

function FieldLegend({ className, ...props }: React.ComponentProps<typeof BaseFieldset.Legend>) {
  return <BaseFieldset.Legend data-slot="field-legend" className={cn('mb-1 text-card-title font-medium text-g-ink', className)} {...props} />;
}

function FieldSeparator({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-separator" role="separator" className={cn('h-px w-full bg-g-line shadow-[0_1px_0_var(--gl-highlight)]', className)} {...props} />;
}

function Form({ className, ...props }: React.ComponentProps<typeof BaseForm>) {
  return <BaseForm data-slot="form" className={cn('flex flex-col gap-5', className)} {...props} />;
}

export { Field, FieldLabel, FieldControl, FieldDescription, FieldError, FieldContent, FieldTitle, FieldGroup, FieldSet, FieldLegend, FieldSeparator, Form };
