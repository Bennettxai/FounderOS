'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import { XYChart, type XYChartProps } from '@/components/ui/xy-chart';

/** Stacked Bar (SPEC §14.2.6): segments stack per category, or to 100 % with `normalized`. `variant="capsule"` rounds every segment fully (L-W04-2). */
export function StackedBar(props: Omit<XYChartProps, 'kind' | 'stacked'>) {
  return <XYChart kind="bar" stacked {...props} />;
}
