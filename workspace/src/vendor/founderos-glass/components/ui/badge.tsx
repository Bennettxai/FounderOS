import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Badge (SPEC §12.2): convex pill tags. Tones move the light (a rim) and carry
 * a 12 % tint, as in GladOS. `solid` is the count badge.
 */
const badgeVariants = cva(
  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill font-[inherit] leading-[1.3] [&_svg]:size-3 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'glass-convex bg-g-card-2 text-g-muted',
        secondary: 'glass-convex bg-g-card text-g-muted',
        outline: 'bg-transparent text-g-muted shadow-[inset_0_0_0_1px_var(--g-ring)]',
        solid: 'bg-g-badge font-medium text-g-ink-inverse',
        destructive: 'glass-convex bg-g-err-soft text-g-err glass-tone-err',
      },
      tone: { neutral: '', accent: '', ok: '', warn: '', err: '' },
      size: { xs: 'gap-1 px-[7px] py-0.5 text-[10px]', sm: 'px-[9px] py-[3px] text-faint', md: 'px-2.5 py-1 text-cap' },
    },
    compoundVariants: [
      { variant: 'default', tone: 'accent', className: 'bg-g-accent-soft text-g-ink glass-tone-accent glass-tone-glow' },
      { variant: 'default', tone: 'ok', className: 'bg-g-ok-soft text-g-ok glass-tone-ok' },
      { variant: 'default', tone: 'warn', className: 'bg-g-warn-soft text-g-warn glass-tone-warn' },
      { variant: 'default', tone: 'err', className: 'bg-g-err-soft text-g-err glass-tone-err' },
      { variant: 'outline', tone: 'accent', className: 'text-g-accent-ink shadow-[inset_0_0_0_1px_rgba(var(--g-accent-rgb),0.45)]' },
      { variant: 'outline', tone: 'ok', className: 'text-g-ok shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--g-ok)_45%,transparent)]' },
      { variant: 'outline', tone: 'warn', className: 'text-g-warn shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--g-warn)_45%,transparent)]' },
      { variant: 'outline', tone: 'err', className: 'text-g-err shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--g-err)_45%,transparent)]' },
    ],
    defaultVariants: { variant: 'default', tone: 'neutral', size: 'sm' },
  },
);

const DOT_TONE: Record<string, string> = {
  neutral: 'bg-current',
  accent: 'bg-g-accent shadow-[0_0_6px_var(--gl-glow)]',
  ok: 'bg-g-ok',
  warn: 'bg-g-warn',
  err: 'bg-g-err',
};
const LIVE_LABEL: Record<string, string> = { neutral: 'Live', accent: 'Live', ok: 'Healthy', warn: 'Warning', err: 'Error' };

export type BadgeProps = React.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants> & {
    /** A leading dot in the tone. */
    dot?: boolean;
    /** The dot breathes (a live status). */
    live?: boolean;
    /** Render as another element, e.g. a link: `render={<a href="/queue" />}`. Its own props win; classes merge. */
    render?: React.ReactElement<{ className?: string }>;
  };

function Badge({ className, variant, tone, size, dot, live, render, children, ...props }: BadgeProps) {
  const t = tone ?? 'neutral';
  const content = (
    <>
      {dot || live ? (
        <span
          data-slot="badge-dot"
          role={live ? 'img' : undefined}
          aria-label={live ? LIVE_LABEL[t] : undefined}
          aria-hidden={live ? undefined : true}
          className={cn('size-1.5 flex-none rounded-full', DOT_TONE[t], live && 'glass-breathe-3')}
        />
      ) : null}
      {children}
    </>
  );
  const classes = cn(badgeVariants({ variant, tone, size }), render && 'outline-none focus-visible:glass-focus', className);
  if (render) {
    // no hooks, so the badge stays server-safe
    return React.cloneElement(render, { 'data-slot': 'badge', 'data-tone': t, ...props, ...render.props, className: cn(classes, render.props.className) } as React.HTMLAttributes<HTMLElement>, content);
  }
  return (
    <span data-slot="badge" data-tone={t} className={classes} {...props}>
      {content}
    </span>
  );
}

export { Badge, badgeVariants };
