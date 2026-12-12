import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';

/** A small convex key (SPEC §13.3). */
function Kbd({ className, ...props }: React.ComponentProps<'kbd'>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'glass-convex inline-flex h-5 min-w-5 select-none items-center justify-center gap-1 rounded-[6px] bg-g-card-2 px-1.5 font-mono text-faint leading-none text-g-muted [&_svg]:size-3',
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="kbd-group" className={cn('inline-flex items-center gap-1', className)} {...props} />;
}

const MAC_KEYS: Record<string, string> = { mod: '⌘', cmd: '⌘', shift: '⇧', alt: '⌥', option: '⌥', ctrl: '⌃', enter: '↵', backspace: '⌫', escape: 'Esc', esc: 'Esc', up: '↑', down: '↓', left: '←', right: '→' };
const PC_KEYS: Record<string, string> = { mod: 'Ctrl', cmd: 'Ctrl', shift: 'Shift', alt: 'Alt', option: 'Alt', ctrl: 'Ctrl', enter: 'Enter', backspace: 'Backspace', escape: 'Esc', esc: 'Esc', up: '↑', down: '↓', left: '←', right: '→' };
/** Before the platform is known (the server render and the first client render): both spellings. */
const BOTH_KEYS: Record<string, string> = { ...PC_KEYS, mod: '⌘/Ctrl', cmd: '⌘/Ctrl', alt: '⌥/Alt', option: '⌥/Alt' };

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return true;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

/**
 * `formatShortcut('mod+k')` → ['⌘', 'K'] on Apple platforms, ['Ctrl', 'K'] elsewhere; `'both'` gives
 * ['⌘/Ctrl', 'K']. A `+` key is written as `ctrl++`. Without the second argument it reads the platform
 * now, so during render use `useShortcut` instead (the server can't know the reader's platform).
 */
export function formatShortcut(combo: string, apple: boolean | 'both' = isApplePlatform()): string[] {
  const map = apple === 'both' ? BOTH_KEYS : apple ? MAC_KEYS : PC_KEYS;
  return combo
    .split(/\+(?=.)/)
    .filter(Boolean)
    .map((k) => map[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1)));
}

const noop = () => () => {};

/**
 * The keys of a shortcut, safe to render on the server: the server and the first client render show
 * both spellings (⌘/Ctrl K), then the reader's platform takes over after hydration.
 */
export function useShortcut(combo: string): string[] {
  const apple = React.useSyncExternalStore<boolean | 'both'>(noop, isApplePlatform, () => 'both');
  return formatShortcut(combo, apple);
}

export { Kbd, KbdGroup };
