'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import { XYChart, type XYChartProps } from '@/components/ui/xy-chart';

/** Line Chart (SPEC §14.2.1): lines draw in with a leading head dot; gaps stay gaps. */
export function LineChart(props: Omit<XYChartProps, 'kind'>) {
  return <XYChart kind="line" {...props} />;
}
