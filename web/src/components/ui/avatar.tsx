'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Avatar as BaseAvatar } from '@base-ui/react/avatar';
import { cn } from '@/lib/utils';

const SIZE = { xs: 'size-6 text-[10px]', sm: 'size-8 text-faint', md: 'size-10 text-cap', lg: 'size-12 text-body', xl: 'size-16 text-card-title', '2xl': 'size-32 text-title' } as const;

export type AvatarProps = React.ComponentProps<typeof BaseAvatar.Root> & { size?: keyof typeof SIZE; shape?: 'circle' | 'rounded' };

/** A convex ring around a photo or initials (SPEC §13.8). */
function Avatar({ className, size = 'md', shape = 'circle', ...props }: AvatarProps) {
  return (
    <BaseAvatar.Root
      data-slot="avatar"
      data-size={size}
      className={cn(
        'relative inline-flex flex-none select-none items-center justify-center bg-g-card-2 align-middle shadow-[var(--g-shadow-sm)]',
        shape === 'circle' ? 'rounded-full' : 'rounded-[30%]',
        SIZE[size],
        className,
      )}
      {...props}
    />
  );
}

function AvatarImage({ className, ...props }: React.ComponentProps<typeof BaseAvatar.Image>) {
  return <BaseAvatar.Image data-slot="avatar-image" className={cn('size-full rounded-[inherit] object-cover', className)} {...props} />;
}

function AvatarFallback({ className, ...props }: React.ComponentProps<typeof BaseAvatar.Fallback>) {
  return <BaseAvatar.Fallback data-slot="avatar-fallback" className={cn('font-medium uppercase text-g-muted', className)} {...props} />;
}

const STATUS = { ok: 'bg-g-ok', warn: 'bg-g-warn', err: 'bg-g-err', accent: 'bg-g-accent shadow-[0_0_6px_var(--gl-glow)]', idle: 'bg-g-dim' } as const;
const STATUS_LABEL = { ok: 'Online', warn: 'Away', err: 'Error', accent: 'Working', idle: 'Offline' } as const;

/** A status dot with a groove ring; `live` breathes. */
function AvatarStatus({ className, tone = 'ok', live, label, ...props }: React.ComponentProps<'span'> & { tone?: keyof typeof STATUS; live?: boolean; label?: string }) {
  return (
    <span
      data-slot="avatar-status"
      role="img"
      aria-label={label ?? STATUS_LABEL[tone]}
      className={cn('absolute bottom-0 end-0 size-2.5 rounded-full ring-2 ring-[var(--g-bg)]', STATUS[tone], live && 'glass-breathe', className)}
      {...props}
    />
  );
}

/** Overlapping avatars with a "+N" count. */
function AvatarGroup({ className, max, children, ...props }: React.ComponentProps<'div'> & { max?: number }) {
  const all = React.Children.toArray(children);
  const shown = max ? all.slice(0, max) : all;
  const rest = all.length - shown.length;
  return (
    <div data-slot="avatar-group" className={cn('flex items-center -space-x-2 [&>[data-slot=avatar]]:ring-2 [&>[data-slot=avatar]]:ring-[var(--g-bg)]', className)} {...props}>
      {shown}
      {rest > 0 ? (
        <span data-slot="avatar" className="relative inline-flex size-8 items-center justify-center rounded-full bg-g-card-2 text-faint text-g-muted shadow-[var(--g-shadow-sm)] ring-2 ring-[var(--g-bg)]">
          +{rest}
        </span>
      ) : null}
    </div>
  );
}

export { Avatar, AvatarImage, AvatarFallback, AvatarStatus, AvatarGroup };
