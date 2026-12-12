'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import { XYChart, type XYChartProps } from '@/components/ui/xy-chart';

/** Area Chart (SPEC §14.2.2): the line draws in; its fill fades the series colour. Stacked or 100 %. */
export function AreaChart(props: Omit<XYChartProps, 'kind'>) {
  return <XYChart kind="area" {...props} />;
}
