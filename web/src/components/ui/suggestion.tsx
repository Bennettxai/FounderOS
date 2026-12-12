'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { cn } from '@/lib/utils';

const Ctx = React.createContext<((text: string) => void) | undefined>(undefined);

/** Suggested prompts: convex chips that pop in with a tight stagger (SPEC §14.4). */
function Suggestions({ onSelect, className, children, label = 'Suggestions', ...props }: Omit<React.ComponentProps<'div'>, 'onSelect'> & { onSelect: (text: string) => void; label?: string }) {
  return (
    <Ctx.Provider value={onSelect}>
      <div data-slot="suggestions" role="group" aria-label={label} className={cn('flex flex-wrap gap-2', className)} {...props}>
        {React.Children.map(children, (child, i) =>
          React.isValidElement<{ style?: React.CSSProperties }>(child) ? React.cloneElement(child, { style: { ...child.props.style, ['--i' as string]: i } }) : child,
        )}
      </div>
    </Ctx.Provider>
  );
}

/** The visible text of a node tree (icons contribute nothing), so `<Suggestion><Icon /> Cut a teaser</Suggestion>` selects "Cut a teaser". */
export function textOf(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function Suggestion({ children, value, className, onClick, ...props }: Omit<React.ComponentProps<'button'>, 'value' | 'onSelect'> & { value?: string }) {
  const onSelect = React.useContext(Ctx);
  const text = value ?? textOf(children).trim();
  return (
    <button
      type="button"
      data-slot="suggestion"
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) onSelect?.(text);
      }}
      className={cn(
        'glass-convex glass-pop glass-transition glass-press inline-flex max-w-full items-center gap-1.5 truncate rounded-pill bg-g-card-2 px-3.5 py-1.5 text-[12.5px] text-g-muted outline-none hover:glass-hl hover:text-g-ink focus-visible:glass-focus [&_svg]:size-3.5',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export { Suggestions, Suggestion };
