import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/card';
import { BigNumber } from '@/components/ui/big-number';
import { Skeleton } from '@/components/ui/skeleton';
import { RimDraw } from '@/components/ui/rim-draw';

export type HeroCardProps = Omit<React.ComponentProps<typeof Card>, 'variant' | 'children'> & {
  label: React.ReactNode;
  /** null renders absent (R11). */
  value?: string | number | null;
  unit?: React.ReactNode;
  caption?: React.ReactNode;
  delta?: React.ReactNode;
  state?: 'ready' | 'loading' | 'error' | 'unconfigured';
  setupHref?: string;
  /** The figure; a Dot Number lands in W5 and can be passed here. */
  figure?: React.ReactNode;
  /** A strip along the bottom (ticks, a sparkline). */
  strip?: React.ReactNode;
  /** Draw an accent rim around the face as it arrives (Rim Draw). */
  emphasis?: boolean;
  children?: React.ReactNode;
};

/**
 * Hero Card (SPEC §14.1.2): the signature surface. No gradient fill: the accent
 * glows behind the frost and the light picks it up. Honest states built in.
 */
function HeroCard({ label, value, unit, caption, delta, state = 'ready', setupHref, figure, strip, emphasis, glow = 'a', className, children, href, as, ...props }: HeroCardProps) {
  // the Set up link lives inside the face, so the face itself can't also be a link or a button (no nested interactive content)
  const setupLink = state === 'unconfigured' && Boolean(setupHref);
  const card = (
    <Card variant="hero" glow={glow} href={setupLink ? undefined : href} as={setupLink ? undefined : as} className={cn('glass-materialise', strip && 'pb-16', emphasis && 'flex-1', className)} {...props}>
      <span className="text-[13px] leading-snug text-g-muted">{label}</span>
      <span className="flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-2">
        {state === 'loading' ? (
          <Skeleton shape="input" height={44} width="55%" />
        ) : state === 'unconfigured' ? (
          <>
            <BigNumber value={null} count={false} />
            {setupHref ? (
              <a href={setupHref} className="rounded-[6px] text-cap text-g-accent-ink underline underline-offset-[3px] outline-none focus-visible:glass-focus">
                Not configured · Set up
              </a>
            ) : (
              <span className="text-cap text-g-muted">Not configured</span>
            )}
          </>
        ) : state === 'error' ? (
          <>
            <BigNumber value={null} count={false} />
            <span className="text-cap text-g-err">Could not load</span>
          </>
        ) : (
          (figure ?? <BigNumber value={value ?? null} unit={unit} />)
        )}
        {state === 'ready' && delta ? delta : null}
      </span>
      {caption ? <span className="text-[13px] text-g-muted">{caption}</span> : null}
      {children}
      {strip ? <div className="absolute inset-x-6 bottom-5">{strip}</div> : null}
    </Card>
  );
  return emphasis ? (
    <RimDraw radius={28} className="flex">
      {card}
    </RimDraw>
  ) : (
    card
  );
}

export { HeroCard };
