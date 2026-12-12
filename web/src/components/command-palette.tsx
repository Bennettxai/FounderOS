'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Clock } from 'lucide-react';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut, useCommandShortcut } from '@/components/ui/command';
import { Spinner } from '@/components/ui/spinner';

/**
 * Command palette block (SPEC §15.2.6): ⌘K from anywhere in the shell.
 * Navigation, Actions and Recent groups with shortcuts; async results show a
 * loading row and their own group. Escape returns focus to where it was.
 */
export type PaletteEntry = {
  id: string;
  label: string;
  icon?: React.ReactNode;
  keywords?: string[];
  shortcut?: string;
  href?: string;
  onSelect?: () => void;
  disabledReason?: string;
};

export type CommandPaletteProps = {
  navigation?: readonly PaletteEntry[];
  actions?: readonly PaletteEntry[];
  recent?: readonly PaletteEntry[];
  /** Async results for the query (brain, files). Debounced 150 ms; aborted when the query changes. */
  search?: (query: string, signal: AbortSignal) => Promise<PaletteEntry[]>;
  searchLabel?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Called for entries with an href (route with your router). */
  navigate?: (href: string) => void;
  shortcutKey?: string;
};

export function CommandPalette({ navigation = [], actions = [], recent = [], search, searchLabel = 'Results', open: openProp, onOpenChange, navigate, shortcutKey = 'k' }: CommandPaletteProps) {
  const [inner, setInner] = React.useState(false);
  const open = openProp ?? inner;
  const setOpen = React.useCallback(
    (o: boolean) => {
      if (openProp == null) setInner(o);
      onOpenChange?.(o);
    },
    [openProp, onOpenChange],
  );
  const toggle = React.useCallback(() => setOpen(!open), [open, setOpen]);
  useCommandShortcut(toggle, shortcutKey);
  const [query, setQuery] = React.useState('');
  const [results, setResults] = React.useState<PaletteEntry[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  React.useEffect(() => {
    if (!search || !query.trim()) {
      setResults([]);
      setLoading(false);
      return;
    }
    const ctl = new AbortController();
    setLoading(true);
    setFailed(false);
    const t = setTimeout(() => {
      search(query, ctl.signal)
        .then((r) => !ctl.signal.aborted && setResults(r))
        .catch(() => !ctl.signal.aborted && setFailed(true))
        .finally(() => !ctl.signal.aborted && setLoading(false));
    }, 150);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [query, search]);

  const run = (e: PaletteEntry) => {
    setOpen(false);
    if (e.onSelect) e.onSelect();
    else if (e.href) (navigate ?? ((h: string) => (window.location.href = h)))(e.href);
  };
  const item = (e: PaletteEntry, searched = false) => (
    <CommandItem
      key={e.id}
      value={`${e.id} ${e.label}`}
      keywords={e.keywords}
      forceMount={searched}
      disabled={Boolean(e.disabledReason)}
      onSelect={() => run(e)}
      title={e.disabledReason}
    >
      {e.icon}
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{e.label}</span>
        {e.disabledReason ? <span className="truncate text-faint text-g-muted">{e.disabledReason}</span> : null}
      </span>
      {e.shortcut ? <CommandShortcut>{e.shortcut}</CommandShortcut> : null}
    </CommandItem>
  );

  return (
    <CommandDialog open={open} onOpenChange={setOpen} commandProps={{ value: query, onValueChange: setQuery }}>
      <CommandInput placeholder="Search or jump to" />
      <CommandList>
        {!loading && !failed ? <CommandEmpty>No matches.</CommandEmpty> : null}
        {recent.length && !query ? (
          <CommandGroup heading="Recent">{recent.map((e) => item({ ...e, icon: e.icon ?? <Clock /> }))}</CommandGroup>
        ) : null}
        {navigation.length ? <CommandGroup heading="Navigation">{navigation.map((e) => item(e))}</CommandGroup> : null}
        {actions.length ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="Actions">{actions.map((e) => item(e))}</CommandGroup>
          </>
        ) : null}
        {search && query.trim() ? (
          <>
            <CommandSeparator />
            <CommandGroup heading={searchLabel}>
              {/* the search already matched these, so the query doesn't filter them again */}
              {loading ? (
                <div aria-hidden className="flex items-center gap-2 px-2.5 py-2 text-cap text-g-muted">
                  <Spinner size="xs" aria-hidden /> Searching
                </div>
              ) : failed ? (
                <div aria-hidden className="px-2.5 py-2 text-cap text-g-err">
                  Search failed. Try again.
                </div>
              ) : (
                results.map((r) => item(r, true))
              )}
            </CommandGroup>
          </>
        ) : null}
      </CommandList>
      <span role="status" className="sr-only">
        {loading ? 'Searching' : failed ? 'Search failed. Try again.' : ''}
      </span>
    </CommandDialog>
  );
}
