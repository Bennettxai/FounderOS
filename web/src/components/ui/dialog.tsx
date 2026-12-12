'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

function Dialog(props: React.ComponentProps<typeof BaseDialog.Root>) {
  return <BaseDialog.Root data-slot="dialog" {...props} />;
}

function DialogTrigger(props: React.ComponentProps<typeof BaseDialog.Trigger>) {
  return <BaseDialog.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(props: React.ComponentProps<typeof BaseDialog.Close>) {
  return <BaseDialog.Close data-slot="dialog-close" {...props} />;
}

/** The scrim: dims and frosts the page; while it is open, page widgets stop frosting (R6). */
function DialogBackdrop({ className, ...props }: React.ComponentProps<typeof BaseDialog.Backdrop>) {
  return <BaseDialog.Backdrop data-slot="dialog-backdrop" className={cn('glass-scrim glass-scrim-enter fixed inset-0 z-50', className)} {...props} />;
}

const SIZE = { sm: 'max-w-[420px] rounded-nested', md: 'max-w-[560px] rounded-card', lg: 'max-w-[720px] rounded-card', xl: 'max-w-[960px] rounded-card' } as const;

export type DialogContentProps = React.ComponentProps<typeof BaseDialog.Popup> & {
  size?: keyof typeof SIZE;
  showCloseButton?: boolean;
  closeLabel?: string;
};

/** A float-frosted panel over a frosted scrim. Materialises, melts (SPEC §12.17). */
function DialogContent({ className, size = 'md', showCloseButton = true, closeLabel = 'Close', children, ...props }: DialogContentProps) {
  return (
    <BaseDialog.Portal>
      <DialogBackdrop />
      <BaseDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto p-4">
        <BaseDialog.Popup
          data-slot="dialog-content"
          data-glass="float"
          className={cn(
            'glass-float glass-enter relative flex max-h-[calc(100dvh-32px)] w-full flex-col overflow-hidden text-body text-g-ink outline-none',
            'data-[nested-dialog-open]:glass-dimmed',
            SIZE[size],
            className,
          )}
          {...props}
        >
          {children}
          {showCloseButton ? (
            <BaseDialog.Close
              data-slot="dialog-close-button"
              aria-label={closeLabel}
              className="absolute end-4 top-4 inline-flex size-7 items-center justify-center rounded-pill text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] hover:text-g-ink focus-visible:glass-focus"
            >
              <X className="size-4" />
            </BaseDialog.Close>
          ) : null}
        </BaseDialog.Popup>
      </BaseDialog.Viewport>
    </BaseDialog.Portal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="dialog-header" className={cn('flex flex-col gap-1 px-6 pb-4 pe-14 pt-6', className)} {...props} />;
}

function DialogBody({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="dialog-body" className={cn('min-h-0 flex-1 overflow-y-auto px-6 pb-6', className)} {...props} />;
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('flex flex-col-reverse gap-2 px-6 py-4 shadow-[inset_0_1px_0_var(--g-line)] sm:flex-row sm:justify-end', className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof BaseDialog.Title>) {
  return <BaseDialog.Title data-slot="dialog-title" className={cn('m-0 text-[19px] font-medium leading-snug text-g-ink', className)} {...props} />;
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof BaseDialog.Description>) {
  return <BaseDialog.Description data-slot="dialog-description" className={cn('m-0 text-cap text-g-muted', className)} {...props} />;
}

export { Dialog, DialogTrigger, DialogClose, DialogBackdrop, DialogContent, DialogHeader, DialogBody, DialogFooter, DialogTitle, DialogDescription };
