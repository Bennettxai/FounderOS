'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { DirectionProvider } from '@base-ui/react/direction-provider';
import { AppearanceProvider, type AppearanceProviderProps } from '@/components/ui/appearance';
import { Ground } from '@/components/ui/ground';

export type AppProviderProps = {
  children: React.ReactNode;
  defaults?: AppearanceProviderProps['defaults'];
  direction?: 'ltr' | 'rtl';
  /** Render the page ground. Default true. */
  ground?: boolean;
};

/**
 * The root of a FounderOS Glass app: appearance (ground, accent, transparency,
 * motion), text direction for Base UI, and the page ground. Pair it with
 * <AppearanceScript /> in <head> so the first paint is right.
 */
export function AppProvider({ children, defaults, direction = 'ltr', ground = true }: AppProviderProps) {
  return (
    <AppearanceProvider defaults={defaults}>
      <DirectionProvider direction={direction}>
        {ground ? <Ground /> : null}
        {children}
      </DirectionProvider>
    </AppearanceProvider>
  );
}
