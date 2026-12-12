import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Muted } from '@/components/ui/typography';
import type { PendingConfirm } from './hooks';

/**
 * The 412 statement (M06 §3.7) in the library alert dialog: the server's
 * title and lines, the budget line when a budget is at its alert level, and
 * the confirm label. Confirming sends the token back; a rate change answers
 * a new statement, shown in place.
 */
export function ConfirmActionDialog({ pending, onConfirm, onDismiss }: { pending: PendingConfirm | null; onConfirm: () => Promise<void>; onDismiss: () => void }) {
  const d = pending?.detail;
  return (
    <AlertDialog open={!!pending} onOpenChange={(o) => !o && onDismiss()} tone={d?.danger ? 'danger' : 'default'}>
      <AlertDialogContent data-testid="compute-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>{d?.title}</AlertDialogTitle>
          <AlertDialogDescription render={<div className="flex flex-col gap-2" />}>
            {d?.lines.map((l) => (
              <span key={l} data-testid="compute-confirm-line">
                {l}
              </span>
            ))}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {d?.budget_line ? <Muted data-testid="compute-budget-line">{d.budget_line}</Muted> : null}
        <AlertDialogFooter>
          <AlertDialogCancel />
          <AlertDialogAction onAction={onConfirm}>{d?.confirm_label ?? 'Confirm'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
