'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Check, Film, Image as ImageIcon, Music, Play, Upload } from 'lucide-react';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Badge } from '@/components/ui/badge';
import { Chip } from '@/components/ui/chip';
import { SearchInput } from '@/components/ui/input-group';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { isReducedMotion } from '@/hooks/use-reduced-motion';

/**
 * Media library block (SPEC §15.2, FounderOS M02 §3.12, §3.15): a grid of
 * footage, photos, styles or assets. Thumb, duration, caption and chips;
 * selection with an accent rim; an optional hover loop. Search, the kind
 * toggle and facet chips are props, so the caller owns the query.
 */
export type MediaItem = {
  id: string;
  kind: 'video' | 'photo' | 'audio' | 'other';
  title: string;
  thumb?: string;
  /** A short muted loop shown while hovered (styles). */
  previewSrc?: string;
  /** "0:42" */
  duration?: string;
  caption?: string;
  chips?: string[];
  badge?: { label: string; tone: 'neutral' | 'accent' | 'ok' | 'warn' | 'err' };
  /** Width / height, e.g. 9/16 for vertical clips. Default 16/9 (9/16 in the portrait layout). */
  ratio?: number;
  /** A second caption line, e.g. "Short · 6 skills". */
  subcaption?: string;
  /** Under the captions: a chip or status of your own. */
  slot?: React.ReactNode;
  /** The family it belongs to: items sharing a group get one header (`groups` names them). */
  group?: string;
};

export type MediaLibraryProps = {
  /** The region's accessible name; give each library on a page its own. */
  label?: string;
  items: MediaItem[];
  loading?: boolean;
  /** Search box: controlled by the caller. */
  query?: string;
  onQueryChange?: (q: string) => void;
  /** The Videos / Photos toggle. */
  kinds?: { value: string; label: string }[];
  kind?: string;
  onKindChange?: (k: string) => void;
  /** Facet chips (time of day, setting, shot type…). */
  facets?: { id: string; label: string; active: boolean; count?: number }[];
  onFacetToggle?: (id: string) => void;
  selectable?: boolean;
  selected?: string[];
  onSelectedChange?: (ids: string[]) => void;
  onOpen?: (item: MediaItem) => void;
  columns?: 3 | 4 | 5 | 6;
  emptyText?: string;
  /** Under the empty title. Default: a hint to loosen the search, shown only while a search or filter is on. */
  emptyDescription?: React.ReactNode;
  /** The library failed to load. */
  error?: string | null;
  onRetry?: () => void;
  /** The source isn't connected: a Not configured state with its Set up link. */
  unconfigured?: { setupHref: string; message?: string };
  /** `portrait` (L-W09-5): 216 px columns of 9:16 cards with two caption lines and a slot. */
  layout?: 'grid' | 'portrait';
  /** Group headers, in order, for items that carry `group`. Items without one come last. */
  groups?: { id: string; label: string; description?: string }[];
  /** Files dropped on the library, or picked from the drop zone (L-W09-6). Turns the drop zone on. */
  onDropFiles?: (files: File[]) => void;
  /** The drop zone's line. */
  dropLabel?: string;
  /** The file picker's `accept`. */
  accept?: string;
  className?: string;
};

/** R15: data-motion decides when set (a user's "Full" wins over the OS), else the OS. */
const reducedMotion = isReducedMotion;

const KIND_ICON = { video: Film, photo: ImageIcon, audio: Music, other: Film } as const;
const COLS = { 3: 'sm:grid-cols-2 lg:grid-cols-3', 4: 'sm:grid-cols-2 lg:grid-cols-4', 5: 'sm:grid-cols-3 lg:grid-cols-5', 6: 'sm:grid-cols-3 lg:grid-cols-6' } as const;

function Tile({ item, selectable, selected, onToggle, onOpen, portrait }: { item: MediaItem; selectable?: boolean; selected: boolean; onToggle: () => void; onOpen?: () => void; portrait?: boolean }) {
  const [hover, setHover] = React.useState(false);
  const Icon = KIND_ICON[item.kind];
  return (
    <div data-slot="media-tile" data-selected={selected ? '' : undefined} className="group/tile relative flex min-w-0 flex-col gap-2" onMouseEnter={() => setHover(Boolean(item.previewSrc) && !reducedMotion())} onMouseLeave={() => setHover(false)}>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          'relative overflow-hidden rounded-well bg-g-well text-start outline-none glass-transition focus-visible:glass-focus',
          'shadow-[var(--g-shadow-sm)] hover:shadow-[var(--g-shadow-sm),0_0_0_1px_rgba(var(--g-accent-rgb),0.25)]',
          selected && 'shadow-[var(--g-shadow-sm),0_0_0_2px_rgba(var(--g-accent-rgb),0.7),0_0_18px_-4px_var(--gl-glow)]',
        )}
      >
        <span className="sr-only">Open {item.title}</span>
        <AspectRatio ratio={item.ratio ?? (portrait ? 9 / 16 : 16 / 9)}>
          {item.previewSrc && hover ? (
            <video src={item.previewSrc} muted autoPlay loop playsInline className="size-full object-cover" />
          ) : item.thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.thumb} alt="" loading="lazy" className="size-full object-cover" />
          ) : (
            <span className="flex size-full items-center justify-center text-g-muted">
              <Icon className="size-6" />
            </span>
          )}
        </AspectRatio>
        {item.duration ? (
          <span className="absolute bottom-1.5 end-1.5 inline-flex items-center gap-1 rounded-pill bg-g-layer-2 px-1.5 py-0.5 text-faint tabular-nums text-g-ink shadow-[var(--g-shadow-sm)]">
            {item.kind === 'video' ? <Play className="size-2.5" /> : null}
            {item.duration}
          </span>
        ) : null}
        {item.badge ? (
          <Badge size="xs" tone={item.badge.tone} className="absolute start-1.5 top-1.5">
            {item.badge.label}
          </Badge>
        ) : null}
      </button>
      {selectable ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${item.title}`}
          onClick={onToggle}
          className={cn(
            'absolute end-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-g-layer-2 shadow-[var(--g-shadow-sm)] outline-none glass-transition focus-visible:glass-focus',
            selected ? 'text-g-accent opacity-100 shadow-[var(--g-shadow-sm),0_0_10px_-2px_var(--gl-glow)]' : 'text-transparent opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100',
          )}
        >
          <Check className="size-3.5" />
        </button>
      ) : null}
      <div className="flex min-w-0 flex-col gap-1 px-0.5">
        <span className="truncate text-[13px] text-g-ink">{item.title}</span>
        {item.caption ? <span className={cn('text-faint text-g-muted', item.subcaption ? 'truncate' : 'line-clamp-2')}>{item.caption}</span> : null}
        {item.subcaption ? <span className="truncate text-faint text-g-muted">{item.subcaption}</span> : null}
        {item.chips?.length ? (
          <span className="flex flex-wrap gap-1">
            {item.chips.map((c) => (
              <Badge key={c} size="xs" variant="outline">
                {c}
              </Badge>
            ))}
          </span>
        ) : null}
        {item.slot ? <span data-slot="media-tile-slot" className="flex flex-wrap gap-1">{item.slot}</span> : null}
      </div>
    </div>
  );
}

/** The dashed drop zone: click to pick files, or drop them anywhere on the library. */
function DropZone({ label, accept, onFiles, active }: { label: string; accept?: string; onFiles: (f: File[]) => void; active: boolean }) {
  const input = React.useRef<HTMLInputElement>(null);
  return (
    <button
      type="button"
      data-slot="media-drop-zone"
      data-active={active ? '' : undefined}
      onClick={() => input.current?.click()}
      className={cn(
        'glass-transition flex w-full items-center justify-center gap-2 rounded-nested px-4 py-5 text-cap text-g-muted outline-none [border:1px_dashed_var(--g-line)] hover:text-g-ink focus-visible:glass-focus',
        'data-[active]:text-g-ink data-[active]:[border-color:rgba(var(--g-accent-rgb),0.7)] data-[active]:shadow-[0_0_18px_-6px_var(--gl-glow)]',
      )}
    >
      <Upload aria-hidden className="size-4" />
      {label}
      <input
        ref={input}
        type="file"
        multiple
        accept={accept}
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length) onFiles(files);
          e.target.value = '';
        }}
      />
    </button>
  );
}

export function MediaLibrary({
  label = 'Media library',
  items,
  loading,
  query,
  onQueryChange,
  kinds,
  kind,
  onKindChange,
  facets,
  onFacetToggle,
  selectable,
  selected = [],
  onSelectedChange,
  onOpen,
  columns = 4,
  emptyText = 'Nothing matches.',
  emptyDescription,
  error,
  onRetry,
  unconfigured,
  layout = 'grid',
  groups,
  onDropFiles,
  dropLabel = 'Drop files anywhere on this tab, or click to choose',
  accept,
  className,
}: MediaLibraryProps) {
  const portrait = layout === 'portrait';
  const gridClass = portrait ? 'grid grid-cols-[repeat(auto-fill,216px)] gap-x-4 gap-y-6' : cn('grid grid-cols-1 gap-x-4 gap-y-5', COLS[columns]);
  const [dragOver, setDragOver] = React.useState(false);
  const depth = React.useRef(0);
  const hasFiles = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  const dropProps = onDropFiles
    ? {
        onDragEnter: (e: React.DragEvent) => {
          if (!hasFiles(e)) return;
          depth.current++;
          setDragOver(true);
        },
        onDragLeave: () => {
          depth.current = Math.max(0, depth.current - 1);
          if (!depth.current) setDragOver(false);
        },
        onDragOver: (e: React.DragEvent) => {
          if (hasFiles(e)) e.preventDefault();
        },
        onDrop: (e: React.DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          depth.current = 0;
          setDragOver(false);
          const files = [...e.dataTransfer.files];
          if (files.length) onDropFiles(files);
        },
      }
    : {};
  // items in their groups, in the order `groups` gives; ungrouped last
  const sections = React.useMemo(() => {
    if (!items.some((it) => it.group)) return [{ id: '', label: '', description: undefined as string | undefined, items }];
    const known = groups ?? [];
    const ids = [...known.map((g) => g.id), ...items.map((it) => it.group ?? '').filter((g, i, a) => a.indexOf(g) === i && !known.some((k) => k.id === g))];
    return ids
      .map((id) => ({ id, label: known.find((g) => g.id === id)?.label ?? id, description: known.find((g) => g.id === id)?.description, items: items.filter((it) => (it.group ?? '') === id) }))
      .filter((sct) => sct.items.length);
  }, [items, groups]);
  const filtering = Boolean(query?.trim()) || Boolean(facets?.some((f) => f.active));
  const settled = !loading && !error && !unconfigured;
  const toggle = (id: string) => onSelectedChange?.(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <section data-slot="media-library" data-layout={layout} data-drag-over={dragOver ? '' : undefined} aria-label={label} className={cn('flex flex-col gap-4', className)} {...dropProps}>
      {onDropFiles ? <DropZone label={dropLabel} accept={accept} onFiles={onDropFiles} active={dragOver} /> : null}
      {onQueryChange || kinds || facets ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {onQueryChange ? <SearchInput className="w-full max-w-80" value={query ?? ''} onValueChange={onQueryChange} placeholder="Search footage" /> : null}
            {kinds?.length ? (
              <ToggleGroup size="sm" value={kind ? [kind] : []} onValueChange={(v) => v[0] && onKindChange?.(v[0] as string)} aria-label="Kind">
                {kinds.map((k) => (
                  <ToggleGroupItem key={k.value} value={k.value}>
                    {k.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            ) : null}
            {settled ? (
              <span className="ms-auto text-cap tabular-nums text-g-muted">
                {selected.length ? `${selected.length} selected · ` : ''}
                {items.length} {items.length === 1 ? 'item' : 'items'}
              </span>
            ) : null}
          </div>
          {facets?.length ? (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filters">
              {facets.map((f) => (
                <Chip key={f.id} size="compact" pressed={f.active} onPressedChange={() => onFacetToggle?.(f.id)} count={f.count}>
                  {f.label}
                </Chip>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {unconfigured ? (
        <Empty kind="unconfigured">
          <EmptyHeader>
            <EmptyMedia>
              <Film />
            </EmptyMedia>
            <Badge variant="outline" size="sm">
              Not configured
            </Badge>
            {unconfigured.message ? <EmptyDescription>{unconfigured.message}</EmptyDescription> : null}
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" render={<a href={unconfigured.setupHref} />} nativeButton={false}>
              Set up
            </Button>
          </EmptyContent>
        </Empty>
      ) : error ? (
        <Empty kind="error">
          <EmptyHeader>
            <EmptyTitle>Couldn&apos;t load the library</EmptyTitle>
            <EmptyDescription>{error}</EmptyDescription>
          </EmptyHeader>
          {onRetry ? (
            <EmptyContent>
              <Button size="sm" onClick={onRetry}>
                Retry
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : loading ? (
        <div className={portrait ? gridClass : cn('grid grid-cols-1 gap-4', COLS[columns])} aria-busy="true">
          {Array.from({ length: columns * 2 }, (_, i) => (
            <div key={i} className="flex flex-col gap-2">
              <Skeleton shape="well" className={cn(portrait ? 'aspect-[9/16]' : 'aspect-video', 'h-auto')} />
              <Skeleton width="70%" height={10} />
            </div>
          ))}
        </div>
      ) : items.length ? (
        <div className="flex flex-col gap-8">
          {sections.map((sct) => (
            <div key={sct.id || 'all'} data-slot="media-group" className="flex flex-col gap-3">
              {sct.label ? (
                <div data-slot="media-group-header" className="flex items-baseline gap-2">
                  <h3 className="m-0 text-[13px] font-medium text-g-ink">{sct.label}</h3>
                  <span className="text-faint tabular-nums text-g-muted">{sct.items.length}</span>
                  {sct.description ? <span className="truncate text-faint text-g-muted">{sct.description}</span> : null}
                </div>
              ) : null}
              <div className={gridClass}>
                {sct.items.map((it) => (
                  <Tile key={it.id} item={it} portrait={portrait} selectable={selectable} selected={selected.includes(it.id)} onToggle={() => toggle(it.id)} onOpen={onOpen ? () => onOpen(it) : undefined} />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia>
              <Film />
            </EmptyMedia>
            <EmptyTitle>{emptyText}</EmptyTitle>
            {emptyDescription !== undefined ? (
              emptyDescription ? <EmptyDescription>{emptyDescription}</EmptyDescription> : null
            ) : filtering ? (
              <EmptyDescription>Try other words or clear a filter.</EmptyDescription>
            ) : null}
          </EmptyHeader>
        </Empty>
      )}
    </section>
  );
}
