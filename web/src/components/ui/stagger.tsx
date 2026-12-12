import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

/**
 * Stagger (SPEC §14.3.3): sets --i on each child so `glass-arrive`, `glass-pop`
 * or `glass-materialise` run in reading order. `effect` adds that utility.
 */
function Stagger({ children, effect = 'arrive', className, as = 'div', ...props }: React.ComponentProps<'div'> & { effect?: 'arrive' | 'pop' | 'materialise' | 'none'; as?: 'div' | 'ul' | 'ol' | 'section' }) {
  const cls = effect === 'none' ? '' : `glass-${effect}`;
  const Tag = as as React.ElementType;
  return (
    <Tag data-slot="stagger" className={className} {...props}>
      {React.Children.map(children, (child, i) =>
        React.isValidElement<{ className?: string; style?: React.CSSProperties }>(child)
          ? React.cloneElement(child, { className: cn(cls, child.props.className), style: { ...child.props.style, ['--i' as string]: i } })
          : child,
      )}
    </Tag>
  );
}

export { Stagger };
