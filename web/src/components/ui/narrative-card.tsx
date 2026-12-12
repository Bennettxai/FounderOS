'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';
import { useReducedMotion } from '@/hooks/use-reduced-motion';

export type NarrativeCardProps = Omit<React.ComponentProps<'article'>, 'title'> & {
  title: React.ReactNode;
  /** The card's main area: a graph, a figure, a sentence. */
  children?: React.ReactNode;
  /** The line under the body, e.g. the daily brief's lead finding. */
  caption?: React.ReactNode;
  /** A small label before the caption ("Brief"). */
  tag?: React.ReactNode;
  /** A link at the foot ({ label, href } or your own node). */
  link?: { label: string; href: string } | React.ReactNode;
  /** Top right: an action of your own (a menu, a button). */
  action?: React.ReactNode;
  /** Stop the drift (a sheet is open, the card is behind something). */
  paused?: boolean;
  /** The three tokens the mesh mixes, from the accent outward. */
  colors?: [string, string, string];
};

/**
 * NarrativeCard (L-W10-3): a 302 × 420 card over a slowly drifting mesh gradient drawn from tokens. The mesh is
 * pre-baked (no backdrop-filter): one layer that turns and slides on the compositor. The drift stops under reduced
 * motion, when `paused`, and while the card is offscreen. Title, body, caption with a tag, a link and an action.
 */
function NarrativeCard({ title, children, caption, tag, link, action, paused, colors = ['var(--g-accent)', 'var(--g-series-2)', 'var(--g-series-3)'], className, ...props }: NarrativeCardProps) {
  const reduced = useReducedMotion();
  const ref = React.useRef<HTMLElement>(null);
  const [visible, setVisible] = React.useState(true);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const drifting = !reduced && !paused && visible;
  const [a, b, c] = colors;
  return (
    <article
      ref={ref}
      data-slot="narrative-card"
      data-drifting={drifting ? '' : undefined}
      className={cn('relative isolate flex h-[420px] w-[302px] max-w-full flex-col overflow-hidden rounded-card p-5 text-g-ink', className)}
      {...props}
    >
      {/* the mesh: pre-baked colour, never a backdrop-filter; it moves on the compositor */}
      <span
        aria-hidden
        data-slot="narrative-mesh"
        className="pointer-events-none absolute -inset-[20%] -z-10 [animation:gl-drift_38s_ease-in-out_infinite] [will-change:transform]"
        style={{
          animationPlayState: drifting ? 'running' : 'paused',
          background: `radial-gradient(40% 35% at 25% 25%, color-mix(in srgb, ${a} 55%, transparent), transparent 70%), radial-gradient(45% 40% at 80% 35%, color-mix(in srgb, ${b} 45%, transparent), transparent 70%), radial-gradient(50% 45% at 45% 85%, color-mix(in srgb, ${c} 45%, transparent), transparent 70%), var(--g-card-2)`,
        }}
      />
      {/* the face's light, on top of the mesh */}
      <span aria-hidden className="glass-face pointer-events-none absolute inset-0 z-10 rounded-[inherit]" />
      <header className="relative z-20 flex items-start gap-2">
        <h3 className="m-0 min-w-0 flex-1 text-card-title font-medium">{title}</h3>
        {action}
      </header>
      <div data-slot="narrative-body" className="relative z-20 flex min-h-0 flex-1 flex-col justify-center py-3">
        {children}
      </div>
      {caption || link ? (
        <footer className="relative z-20 flex flex-col gap-1.5">
          {caption ? (
            <p className="m-0 text-cap text-g-ink">
              {tag ? <span className="me-1.5 rounded-pill bg-[color-mix(in_srgb,var(--g-ink)_12%,transparent)] px-1.5 py-0.5 text-faint font-medium uppercase tracking-wider">{tag}</span> : null}
              {caption}
            </p>
          ) : null}
          {link && typeof link === 'object' && 'href' in (link as object) && 'label' in (link as object) ? (
            <a href={(link as { href: string }).href} className="w-fit rounded-pill text-cap text-g-accent-ink underline underline-offset-2 outline-none focus-visible:glass-focus">
              {(link as { label: string }).label}
            </a>
          ) : (
            (link as React.ReactNode)
          )}
        </footer>
      ) : null}
    </article>
  );
}

export { NarrativeCard };
