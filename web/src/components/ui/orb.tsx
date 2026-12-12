'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

export type OrbProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  /** The diameter: px or any CSS length. It sets `--orb-size` on the face, a registered length, so a change transitions. */
  size?: number | string;
  /**
   * Real frost over moving content (a canvas, video). On by default: the orb is the one face that sits over the
   * Brain's WebGL field. Its radius is `--gl-frost` (3 px), which also transitions: thin it to 1 px when the core opens.
   */
  frost?: boolean;
  /** The light breathes: `true` three times and rests (L-W03-2), `'loop'` for as long as a process runs. */
  breathe?: boolean | 'loop';
  /** Centred inside the face: a count, an icon, a mark. */
  children?: React.ReactNode;
  /** Below the face: a name, a count line, a state. */
  caption?: React.ReactNode;
  /** Props for the round face itself (style it, set `--gl-frost`). */
  faceProps?: React.ComponentProps<'div'>;
};

/**
 * Orb (L-W06-1): a round thick-glass face. The face's rim, low light, pool and drop follow the circle; its frost is
 * real (glass-frost) because it floats over moving content. Size and frost are registered custom properties, so a
 * class or style change animates them.
 */
function Orb({ size = 160, frost = true, breathe, caption, children, className, faceProps, ...props }: OrbProps) {
  const sizeValue = typeof size === 'number' ? `${size}px` : size;
  return (
    <div data-slot="orb" className={cn('inline-flex flex-col items-center gap-3', className)} {...props}>
      <div
        data-slot="orb-face"
        data-glass="page"
        data-breathe={breathe ? (breathe === 'loop' ? 'loop' : 'once') : undefined}
        {...faceProps}
        className={cn(
          'glass-face relative grid size-[var(--orb-size)] flex-none place-items-center rounded-full',
          // a thicker lens than a card: more pool at the bottom and a soft highlight under the top rim
          '[--gl-pool-a:14%] [--gl-face-extra:inset_0_18px_28px_-20px_color-mix(in_srgb,var(--gl-tint)_22%,transparent)]',
          'transition-[--orb-size,--gl-frost] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease)]',
          frost && 'glass-frost',
          breathe === 'loop' ? 'glass-orb-breathe' : breathe ? 'glass-orb-breathe-3' : null,
          faceProps?.className,
        )}
        style={{ ['--orb-size' as string]: sizeValue, ...faceProps?.style }}
      >
        <div data-slot="orb-nucleus" className="relative grid place-items-center text-center">
          {children}
        </div>
      </div>
      {caption ? (
        <div data-slot="orb-caption" className="flex flex-col items-center gap-0.5 text-center">
          {caption}
        </div>
      ) : null}
    </div>
  );
}

export { Orb };
