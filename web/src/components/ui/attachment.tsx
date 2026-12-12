'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { AlertCircle, File, FileAudio, FileImage, FileVideo, X } from 'lucide-react';
import { cn } from '@/lib/utils';

const ICON = { file: File, image: FileImage, video: FileVideo, audio: FileAudio } as const;

export function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

export type AttachmentProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  name: string;
  size?: number;
  kind?: keyof typeof ICON;
  /** Image thumbnail URL. */
  src?: string;
  /** 0–100 while uploading; null or undefined when done. */
  progress?: number | null;
  error?: string;
  onRemove?: () => void;
  removeLabel?: string;
};

/** A convex file chip; an upload fill runs along its bottom (SPEC §14.4). */
function Attachment({ name, size, kind = 'file', src, progress, error, onRemove, removeLabel, className, ...props }: AttachmentProps) {
  const Icon = error ? AlertCircle : ICON[kind];
  const uploading = progress != null && progress < 100;
  return (
    <div
      data-slot="attachment"
      title={error ?? name}
      className={cn(
        'glass-convex relative inline-flex max-w-60 items-center gap-2 overflow-hidden rounded-[12px] bg-g-card-2 py-1.5 pe-1.5 ps-1.5 text-cap text-g-ink',
        error && '[--gl-hl:inset_0_0_0_1px_var(--g-err)]',
        className,
      )}
      {...props}
    >
      {src && kind === 'image' && !error ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="size-7 flex-none rounded-[8px] object-cover" />
      ) : (
        <span className={cn('glass-well flex size-7 flex-none items-center justify-center rounded-[8px]', error ? 'text-g-err' : 'text-g-muted')}>
          <Icon className="size-3.5" />
        </span>
      )}
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate">{name}</span>
        <span className={cn('text-faint', error ? 'text-g-err' : 'text-g-muted')}>{error ?? (uploading ? `${Math.round(progress!)} %` : size != null ? formatBytes(size) : kind)}</span>
      </span>
      {onRemove ? (
        <button type="button" aria-label={removeLabel ?? `Remove ${name}`} onClick={onRemove} className="inline-flex size-6 flex-none items-center justify-center rounded-pill text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus">
          <X className="size-3.5" />
        </button>
      ) : null}
      {uploading ? (
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-g-well">
          <span className="block h-full bg-g-accent shadow-[0_0_6px_var(--gl-glow)] transition-[width] duration-[var(--dur-overlay)]" style={{ width: `${progress}%` }} />
        </span>
      ) : null}
    </div>
  );
}

function AttachmentList({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="attachment-list" role="group" className={cn('flex flex-wrap gap-1.5', className)} {...props} />;
}

export { Attachment, AttachmentList };
