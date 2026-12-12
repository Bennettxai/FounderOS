'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import { XYChart, type XYChartProps } from '@/components/ui/xy-chart';

/** Bar Chart (SPEC §14.2.5): grouped bars grow from the baseline in reading order. */
export function BarChart(props: Omit<XYChartProps, 'kind' | 'stacked' | 'normalized'>) {
  return <XYChart kind="bar" {...props} />;
}
