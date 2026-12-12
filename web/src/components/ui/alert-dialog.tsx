'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { AlertDialog as BaseAlertDialog } from '@base-ui/react/alert-dialog';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';

type Ctx = {
  /** Close through Base UI, so onOpenChange gets real event details. */
  close: () => void;
  tone: 'default' | 'danger';
  error: string | null;
  setError: (e: string | null) => void;
  /** True while an action's Promise is pending: Cancel, Escape and outside presses can't close. */
  pending: boolean;
  setPending: (p: boolean) => void;
  /** Bumped every time the dialog closes; a result from an earlier opening is ignored. */
  session: React.RefObject<number>;
};
const AlertCtx = React.createContext<Ctx>({ close: () => {}, tone: 'default', error: null, setError: () => {}, pending: false, setPending: () => {}, session: { current: 0 } });

export type AlertDialogProps = React.ComponentProps<typeof BaseAlertDialog.Root> & { tone?: 'default' | 'danger' };

/**
 * A confirm (SPEC §13.19). The action may return a Promise: it shows busy and
 * the dialog stays open until it settles; a rejection shows in the dialog.
 */
function AlertDialog({ open, defaultOpen, onOpenChange, tone = 'default', actionsRef, ...props }: AlertDialogProps) {
  const [inner, setInner] = React.useState(defaultOpen ?? false);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const pendingRef = React.useRef(false);
  pendingRef.current = pending;
  const ownActions = React.useRef<BaseAlertDialog.Root.Actions | null>(null);
  const actions = actionsRef ?? ownActions;
  const session = React.useRef(0);
  const current = open ?? inner;

  React.useEffect(() => {
    if (current) return;
    session.current += 1;
    setError(null);
    setPending(false);
  }, [current]);

  const close = React.useCallback(() => actions.current?.close(), [actions]);

  return (
    <AlertCtx.Provider value={{ close, tone, error, setError, pending, setPending, session }}>
      <BaseAlertDialog.Root
        data-slot="alert-dialog"
        open={current}
        actionsRef={actions}
        onOpenChange={(o, d) => {
          // a pending action keeps the dialog open; only the action itself closes it
          if (!o && pendingRef.current && d.reason !== 'imperative-action') {
            d.cancel();
            return;
          }
          if (open === undefined) setInner(o);
          if (!o) setError(null);
          onOpenChange?.(o, d);
        }}
        {...props}
      />
    </AlertCtx.Provider>
  );
}

function AlertDialogTrigger(props: React.ComponentProps<typeof BaseAlertDialog.Trigger>) {
  return <BaseAlertDialog.Trigger data-slot="alert-dialog-trigger" {...props} />;
}

function AlertDialogContent({ className, children, ...props }: React.ComponentProps<typeof BaseAlertDialog.Popup>) {
  const { error } = React.useContext(AlertCtx);
  return (
    <BaseAlertDialog.Portal>
      <BaseAlertDialog.Backdrop className="glass-scrim glass-scrim-enter fixed inset-0 z-50" />
      <BaseAlertDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <BaseAlertDialog.Popup
          data-slot="alert-dialog-content"
          data-glass="float"
          className={cn('glass-float glass-enter flex w-full max-w-[420px] flex-col gap-4 rounded-nested p-6 text-body text-g-ink outline-none', className)}
          {...props}
        >
          {children}
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </BaseAlertDialog.Popup>
      </BaseAlertDialog.Viewport>
    </BaseAlertDialog.Portal>
  );
}

function AlertDialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-dialog-header" className={cn('flex flex-col gap-1.5', className)} {...props} />;
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-dialog-footer" className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)} {...props} />;
}

function AlertDialogTitle({ className, ...props }: React.ComponentProps<typeof BaseAlertDialog.Title>) {
  return <BaseAlertDialog.Title data-slot="alert-dialog-title" className={cn('m-0 text-[17px] font-medium text-g-ink', className)} {...props} />;
}

function AlertDialogDescription({ className, ...props }: React.ComponentProps<typeof BaseAlertDialog.Description>) {
  return <BaseAlertDialog.Description data-slot="alert-dialog-description" className={cn('m-0 text-cap leading-relaxed text-g-muted', className)} {...props} />;
}

/** Closes the dialog. Disabled while an action is pending. */
function AlertDialogCancel({ children = 'Cancel', disabled, ...props }: React.ComponentProps<typeof Button>) {
  const { tone, pending } = React.useContext(AlertCtx);
  return (
    <BaseAlertDialog.Close
      data-slot="alert-dialog-cancel"
      disabled={disabled || pending}
      render={<Button variant="ghost" autoFocus={tone === 'danger'} disabled={disabled || pending} {...props} />}
    >
      {children}
    </BaseAlertDialog.Close>
  );
}

export type AlertDialogActionProps = Omit<React.ComponentProps<typeof Button>, 'onClick'> & {
  /** Return a Promise to keep the dialog open (busy) until it settles. */
  onAction?: () => void | Promise<unknown>;
};

function AlertDialogAction({ onAction, children, variant, ...props }: AlertDialogActionProps) {
  const { close, tone, setError, setPending, session } = React.useContext(AlertCtx);
  const [busy, setBusy] = React.useState(false);
  return (
    <Button
      data-slot="alert-dialog-action"
      variant={variant ?? (tone === 'danger' ? 'danger' : 'primary')}
      busy={busy}
      onClick={async () => {
        if (busy) return;
        const opened = session.current;
        setError(null);
        try {
          const r = onAction?.();
          if (r && typeof (r as Promise<unknown>).then === 'function') {
            setBusy(true);
            setPending(true);
            await r;
          }
          if (session.current === opened) close();
        } catch (e) {
          if (session.current === opened) setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
          setPending(false);
        }
      }}
      {...props}
    >
      {children}
    </Button>
  );
}

export { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogFooter, AlertDialogTitle, AlertDialogDescription, AlertDialogCancel, AlertDialogAction };
