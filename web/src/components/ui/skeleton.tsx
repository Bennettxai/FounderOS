import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

const SHAPE = {
  line: 'rounded-[6px]',
  card: 'rounded-card',
  nested: 'rounded-nested',
  well: 'rounded-well',
  input: 'rounded-input',
  pill: 'rounded-pill',
} as const;

export type SkeletonProps = React.ComponentProps<'div'> & {
  shape?: keyof typeof SHAPE;
  width?: number | string;
  height?: number | string;
  /** Render n text lines (the last one shorter). */
  lines?: number;
};

/** A sunk well with a light sweeping along it (SPEC §12.22). Static under reduced motion. */
function Skeleton({ className, shape = 'line', width, height, lines, style, ...props }: SkeletonProps) {
  if (lines && lines > 1) {
    return (
      <div data-slot="skeleton-lines" aria-hidden className={cn('flex flex-col gap-2', className)} {...props}>
        {Array.from({ length: lines }, (_, i) => (
          <Skeleton key={i} shape="line" height={height ?? 10} width={i === lines - 1 ? '62%' : '100%'} />
        ))}
      </div>
    );
  }
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn('glass-sweep block bg-g-well shadow-[inset_0_1px_3px_var(--gl-shade)]', SHAPE[shape], !height && 'h-3', className)}
      style={{ width, height, ...style }}
      {...props}
    />
  );
}

export { Skeleton };
