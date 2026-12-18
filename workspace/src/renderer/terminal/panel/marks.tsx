/**
 * The small marks a changed file carries: its status square and its +/−
 * counts. Markup, class names and colours follow Paradev's StatusIndicator,
 * DiffStatText and ChangesStats (apps/desktop/src/renderer/routes/
 * _authenticated/_dashboard/components/, MIT, see THIRD_PARTY_NOTICES.md);
 * the icons are lucide's squares where Paradev uses the VS Code set.
 */
import { cn } from '@superset/ui/utils';
import { SquareArrowRight, SquareDot, SquareMinus, SquarePlus, type LucideIcon } from 'lucide-react';
import type { ChangeStatus } from '../../../shared/workspace-data';

const STATUS: Record<ChangeStatus, { icon: LucideIcon; color: string; label: string }> = {
  added: { icon: SquarePlus, color: 'text-green-700 dark:text-green-400', label: 'Added' },
  untracked: { icon: SquarePlus, color: 'text-green-700 dark:text-green-400', label: 'Untracked' },
  modified: { icon: SquareDot, color: 'text-yellow-600 dark:text-yellow-400', label: 'Modified' },
  deleted: { icon: SquareMinus, color: 'text-red-700 dark:text-red-500', label: 'Deleted' },
  renamed: { icon: SquareArrowRight, color: 'text-blue-600 dark:text-blue-400', label: 'Renamed' },
};

export function statusLabel(status: ChangeStatus): string {
  return STATUS[status].label;
}

export function StatusMark({ status, className }: { status: ChangeStatus; className?: string }) {
  const { icon: Icon, color, label } = STATUS[status];
  return (
    <span className={cn('shrink-0', color, className)} title={label} data-status={status}>
      <Icon className="h-3 w-3" aria-label={label} />
    </span>
  );
}

/** "+12 −3" in Paradev's row colours. Nothing when there is nothing to count. */
export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  if (additions === 0 && deletions === 0) return null;
  return (
    <span className="tabular-nums">
      {additions > 0 && <span className="text-green-400">+{additions}</span>}
      {additions > 0 && deletions > 0 && ' '}
      {deletions > 0 && <span className="text-red-400">−{deletions}</span>}
    </span>
  );
}

/** The totals at the top of the Changes tab: both numbers, always, in Paradev's totals colours. */
export function TotalsStat({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <>
      <span className="tabular-nums text-[#34d399]">+{additions}</span>
      <span className="tabular-nums text-[#f87171]">−{deletions}</span>
    </>
  );
}
