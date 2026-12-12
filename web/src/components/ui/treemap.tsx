'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { insetRect, treemapLayout } from '@/lib/chart-math';
import { useInView } from '@/hooks/use-in-view';
import { ChartContainer, ChartDataTable, ChartLive, ChartStage, ChartState, ChartTooltip, SERIES, useChartSize, type ChartStateKind } from '@/components/ui/chart';

export type TreemapBlock = {
  id: string;
  label: string;
  /** The block's area. null or 0 is not drawn (it stays in the table as "No data" or 0). */
  value: number | null;
  /** Printed under the label: "$4.2K". Default the formatted value. */
  sub?: string;
  color?: string;
  /** The "Everything else, N more" or "Untracked" block: drawn on the track, never coloured. */
  rest?: boolean;
};

export type TreemapProps = {
  blocks: readonly TreemapBlock[];
  /** Accessible name, e.g. "Revenue share by content". */
  label: string;
  height?: number;
  format?: (v: number) => string;
  /** Blocks become buttons; Enter or a click pins one. */
  onSelect?: (block: TreemapBlock) => void;
  /** The pinned block. */
  selected?: string | null;
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

const GAP = 4;

/**
 * Treemap (SPEC §14.2.18, GladOS GTreemap): squarified blocks with 4 px gaps,
 * a tint of the block's colour and its label in ink. Labels truncate, and a
 * block too small for one carries it in the tooltip. Blocks fill in on first
 * view; hovering one raises its light.
 */
export function Treemap({ blocks, label, height = 280, format = (v) => v.toLocaleString('en-US'), onSelect, selected = null, state = 'ready', onRetry, setupHref, emptyText, className }: TreemapProps) {
  const [sizeRef, { width }] = useChartSize<HTMLDivElement>();
  const [viewRef, inView] = useInView<HTMLDivElement>();
  const [active, setActive] = React.useState<number | null>(null);
  const total = blocks.reduce((s, b) => s + (b.value != null && Number.isFinite(b.value) && b.value > 0 ? b.value : 0), 0);
  const effective: ChartStateKind = state === 'ready' && total === 0 ? 'empty' : state;
  const rects = width > 0 ? treemapLayout(blocks.map((b) => b.value), { x: 0, y: 0, w: width, h: height }) : [];
  const share = (v: number | null) => (v != null && total ? `${Math.round((v / total) * 100)} %` : '—');
  const text = (b: TreemapBlock) => `${b.label}: ${b.value == null ? 'No data' : `${b.sub ?? format(b.value)}, ${share(b.value)}`}`;
  // draw order: largest first, so tab order follows size
  const ar = active != null ? (rects[active] ?? null) : null;
  const order = blocks.map((b, i) => i).sort((a, b) => (blocks[b].value ?? 0) - (blocks[a].value ?? 0));
  // display-only: the image is one tab stop and arrows walk the drawn blocks in size order, so small blocks'
  // labels are reachable without a mouse
  const drawn = order.filter((i) => rects[i]);
  const [byKey, setByKey] = React.useState(false);
  const step = (to: (pos: number) => number) => {
    if (!drawn.length) return;
    setByKey(true);
    setActive((a) => drawn[Math.max(0, Math.min(drawn.length - 1, to(a == null ? -1 : drawn.indexOf(a))))]);
  };

  return (
    <ChartContainer label={label} className={className}>
      {effective !== 'ready' ? (
        <ChartState state={effective} height={height} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
      ) : (
        <ChartStage className="p-1.5">
          <div ref={sizeRef} className="relative w-full" style={{ height }}>
            <div
              ref={viewRef}
              role={onSelect ? 'group' : 'img'}
              aria-label={label}
              tabIndex={onSelect ? undefined : 0}
              className={cn('absolute inset-0', !onSelect && 'rounded-[10px] outline-none focus-visible:glass-focus')}
              onKeyDown={
                onSelect
                  ? undefined
                  : (e) => {
                      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') step((p) => p + 1);
                      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') step((p) => (p < 0 ? drawn.length : p) - 1);
                      else if (e.key === 'Home') step(() => 0);
                      else if (e.key === 'End') step(() => drawn.length - 1);
                      else if (e.key === 'Escape') setActive(null);
                      else return;
                      e.preventDefault();
                    }
              }
              onBlur={
                onSelect
                  ? undefined
                  : () => {
                      setActive(null);
                      setByKey(false);
                    }
              }
            >
              {order.map((i) => {
                const b = blocks[i];
                const q = rects[i];
                if (!q) return null;
                const r = insetRect(q, GAP);
                const col = b.rest ? 'var(--g-track-soft)' : (b.color ?? SERIES[i % SERIES.length]);
                const small = r.w < 64 || r.h < 40;
                const pinned = selected === b.id;
                const Tag = onSelect ? 'button' : 'div';
                return (
                  <Tag
                    key={b.id}
                    type={onSelect ? 'button' : undefined}
                    aria-label={onSelect ? text(b) : undefined}
                    aria-pressed={onSelect ? pinned : undefined}
                    data-rest={b.rest || undefined}
                    data-selected={pinned || undefined}
                    onClick={onSelect ? () => onSelect(b) : undefined}
                    onPointerEnter={() => {
                      setByKey(false);
                      setActive(i);
                    }}
                    onPointerLeave={() => setActive((a) => (a === i ? null : a))}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive((a) => (a === i ? null : a))}
                    className={cn(
                      'group/block absolute flex flex-col items-start justify-start gap-0.5 overflow-hidden rounded-[10px] p-2.5 text-start',
                      'bg-[color-mix(in_srgb,var(--tree-c)_26%,transparent)] [:root[data-ground=white]_&]:bg-[color-mix(in_srgb,var(--tree-c)_22%,transparent)]',
                      'shadow-[inset_3px_0_0_var(--tree-c)] transition-[background-color,box-shadow] duration-[var(--dur-colour)]',
                      'hover:bg-[color-mix(in_srgb,var(--tree-c)_38%,transparent)] hover:shadow-[inset_3px_0_0_var(--tree-c),inset_0_0_0_1px_var(--g-ring)]',
                      onSelect && 'cursor-pointer outline-none focus-visible:glass-focus',
                      pinned && 'shadow-[inset_3px_0_0_var(--tree-c),inset_0_0_0_1.5px_var(--g-ink)]',
                      inView ? 'glass-pop' : 'scale-95',
                    )}
                    style={{ left: r.x, top: r.y, width: r.w, height: r.h, ['--tree-c' as string]: col, ['--i' as string]: Math.min(order.indexOf(i), 10) }}
                  >
                    {!small ? (
                      <>
                        <span className={`max-w-full text-cap font-medium text-g-ink ${r.h >= 72 && r.w >= 120 ? 'line-clamp-2' : 'truncate'}`}>{b.label}</span>
                        <span className="max-w-full truncate text-faint tabular-nums text-g-ink">
                          {b.value == null ? '—' : (b.sub ?? format(b.value))} · {share(b.value)}
                        </span>
                      </>
                    ) : null}
                  </Tag>
                );
              })}
            </div>
            {ar && active != null ? (
              <ChartTooltip
                x={ar.x + ar.w / 2}
                y={ar.y + ar.h / 2}
                containerWidth={width}
                title={blocks[active].label}
                lines={[<span key="v">{text(blocks[active]).slice(blocks[active].label.length + 2)}</span>]}
              />
            ) : null}
          </div>
        </ChartStage>
      )}
      <ChartLive>{!onSelect && effective === 'ready' && byKey && active != null && blocks[active] ? text(blocks[active]) : ''}</ChartLive>
      <ChartDataTable caption={label} columns={['Item', 'Value', 'Share']} rows={blocks.map((b) => [b.label, b.value == null ? null : (b.sub ?? format(b.value)), b.value == null ? null : share(b.value)])} />
    </ChartContainer>
  );
}
