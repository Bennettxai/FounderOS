'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';
import { useIndicator } from '@/hooks/use-indicator';

export type PillNavItem = { id: string; label: React.ReactNode; icon?: React.ReactNode; badge?: React.ReactNode; href?: string };

export type PillNavProps = {
  items: PillNavItem[];
  activeId: string;
  onSelect?: (id: string) => void;
  label: string;
  orientation?: 'horizontal' | 'vertical';
  className?: string;
};

/**
 * Pill Nav (SPEC §14.1.9, GladOS GPillNav): convex pills; the current one's lit
 * face slides between pills (Nav Flip). Overflows by scrolling, never a mask.
 */
export function PillNav({ items, activeId, onSelect, label, orientation = 'horizontal', className }: PillNavProps) {
  const ref = useIndicator<HTMLUListElement>('[aria-current="page"]', [activeId]);
  return (
    <nav aria-label={label} data-slot="pill-nav" className={cn(orientation === 'horizontal' && 'overflow-x-auto [scrollbar-width:none]', className)}>
      <ul ref={ref} className={cn('relative m-0 flex list-none gap-2 p-1', orientation === 'vertical' && 'flex-col')}>
        <li
          aria-hidden
          className="pointer-events-none absolute start-0 top-0 rounded-pill opacity-0 glass-convex glass-current [[data-indicator]>&]:opacity-100 h-[var(--active-tab-height)] w-[var(--active-tab-width)] translate-x-[var(--active-tab-left)] translate-y-[var(--active-tab-top)] transition-[translate,width,height] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)]"
        />
        {items.map((it) => {
          const current = it.id === activeId;
          const Tag = it.href ? 'a' : 'button';
          return (
            <li key={it.id} className="relative z-[1]">
              <Tag
                href={it.href}
                type={it.href ? undefined : 'button'}
                aria-current={current ? 'page' : undefined}
                onClick={(e: React.MouseEvent) => {
                  if (onSelect) {
                    e.preventDefault();
                    onSelect(it.id);
                  }
                }}
                className={cn(
                  'flex items-center gap-2.5 whitespace-nowrap rounded-pill px-4 py-2.5 text-body no-underline outline-none glass-transition focus-visible:glass-focus',
                  current ? 'text-g-ink [&_[data-icon]]:text-g-accent' : 'glass-convex bg-g-card text-g-muted hover:text-g-ink hover:glass-hl',
                )}
              >
                {it.icon ? <span data-icon className="inline-flex text-g-muted [&_svg]:size-4">{it.icon}</span> : null}
                <span className="truncate">{it.label}</span>
                {it.badge != null ? <span className="ms-auto rounded-pill bg-g-card-2 px-2 py-0.5 text-faint text-g-muted shadow-[var(--g-shadow-sm)]">{it.badge}</span> : null}
              </Tag>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
