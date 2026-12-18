import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Card: the glass face (SPEC §12.3). Transparent, shaped only by light; its frost is pre-baked (no
 * backdrop-filter) unless `frost` says content really moves underneath (L-W03-1).
 * `raised` is thinner glass for cards inside cards, `hero` is lit by the accent
 * glowing behind the frost, `well` is sunk. `interactive` raises the light on
 * hover. Server-safe: no hooks.
 */
const cardVariants = cva('relative block min-w-0 text-g-ink text-start no-underline font-[inherit]', {
  variants: {
    variant: {
      default: 'glass-face rounded-card',
      raised: 'glass-face glass-raised rounded-nested',
      hero: 'glass-face glass-hero rounded-card flex flex-col items-center text-center gap-2 min-h-[250px]',
      well: 'glass-well rounded-well',
    },
    padding: {
      none: '',
      sm: 'p-4',
      md: 'p-5',
      lg: 'p-6',
    },
    interactive: {
      true: 'glass-interactive outline-none focus-visible:glass-focus',
      false: '',
    },
  },
  compoundVariants: [{ variant: 'well', padding: 'lg', className: 'px-4 py-3' }],
  defaultVariants: { variant: 'default', padding: 'lg', interactive: false },
});

type CardElement = 'div' | 'section' | 'article' | 'li' | 'a' | 'button';

export type CardProps = Omit<React.HTMLAttributes<HTMLElement>, 'color'> &
  VariantProps<typeof cardVariants> & {
    /** The element to render. `a` and `button` make the card interactive. */
    as?: CardElement;
    href?: string;
    /** Hero glow position. */
    glow?: 'a' | 'b' | 'c';
    /** Lower the light and dim the contents (past or out-of-range items). */
    dimmed?: boolean | 'strong';
    /** The selected face: the light turns to the accent (never a fill). */
    selected?: boolean;
    /** Real frost (backdrop-filter) for a card that sits over moving content: a canvas, video, a list scrolling under it. */
    frost?: boolean;
    ref?: React.Ref<HTMLElement>;
  };

function Card({ className, variant, padding, interactive, as, href, glow, dimmed, selected, frost, ref, ...props }: CardProps) {
  const Tag = (as ?? (href ? 'a' : 'div')) as React.ElementType;
  const isAction = Tag === 'a' || Tag === 'button';
  return (
    <Tag
      ref={ref}
      href={href}
      type={Tag === 'button' ? 'button' : undefined}
      data-slot="card"
      data-glass="page"
      data-variant={variant ?? 'default'}
      data-glow={variant === 'hero' ? (glow ?? 'a') : undefined}
      data-dimmed={dimmed === 'strong' ? 'strong' : dimmed ? '' : undefined}
      data-interactive={isAction || interactive ? '' : undefined}
      data-selected={selected ? '' : undefined}
      aria-pressed={Tag === 'button' && selected !== undefined ? selected : undefined}
      className={cn(
        cardVariants({ variant, padding, interactive: interactive ?? isAction }),
        dimmed && 'glass-dimmed',
        selected && 'glass-face-on',
        frost && variant !== 'well' && 'glass-frost',
        className,
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        'grid auto-rows-min grid-rows-[auto_auto] items-start gap-1 has-data-[slot=card-action]:grid-cols-[1fr_auto]',
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-title" className={cn('text-card-title leading-snug font-medium text-g-ink', className)} {...props} />;
}

function CardDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-description" className={cn('text-cap leading-normal text-g-muted', className)} {...props} />;
}

function CardAction({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-action"
      className={cn('col-start-2 row-span-2 row-start-1 self-start justify-self-end', className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('pt-4 first:pt-0', className)} {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-footer" className={cn('flex items-center gap-2 pt-4', className)} {...props} />;
}

export type CardMediaProps = React.ComponentProps<'div'> & { caption?: React.ReactNode };

/** Media clipped to the card's nested radius, 16:9 by default, with an optional caption. */
function CardMedia({ className, caption, children, ...props }: CardMediaProps) {
  return (
    <div
      data-slot="card-media"
      className={cn(
        'relative mb-4 aspect-video overflow-hidden rounded-nested bg-g-well [&>img]:block [&>img]:size-full [&>img]:object-cover [&>video]:block [&>video]:size-full [&>video]:object-cover',
        className,
      )}
      {...props}
    >
      {children}
      {caption ? (
        <div
          data-slot="card-media-caption"
          className="absolute inset-x-0 bottom-0 bg-[linear-gradient(to_top,var(--g-scrim),transparent)] px-4 py-3 text-cap text-g-ink"
        >
          {caption}
        </div>
      ) : null}
    </div>
  );
}

export { Card, CardHeader, CardTitle, CardDescription, CardAction, CardContent, CardFooter, CardMedia, cardVariants };
