'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

/**
 * Command (SPEC §13.26): a filterable list driven from its input
 * (aria-activedescendant), cmdk-style. Items hide when they don't match;
 * groups hide when empty. CommandDialog puts it in a glass dialog on ⌘K.
 */
type Ctx = {
  query: string;
  setQuery: (q: string) => void;
  active: string | null;
  setActive: (id: string | null) => void;
  listId: string;
  filter: (value: string, query: string, keywords?: string[]) => number;
  visible: number;
  refresh: () => void;
  select: (id: string) => void;
};
const CommandCtx = React.createContext<Ctx | null>(null);
const useCommand = () => {
  const c = React.useContext(CommandCtx);
  if (!c) throw new Error('Command parts must be inside <Command>');
  return c;
};

/** The visible text of an item's children (icons have none), for the default filter value. */
function textOf(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

/** A forgiving score: every query character in order; earlier and word-start matches score higher. */
export function defaultFilter(value: string, query: string, keywords: string[] = []): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  let best = 0;
  for (const hay of [value, ...keywords].map((s) => s.toLowerCase())) {
    if (hay.includes(q)) best = Math.max(best, hay.startsWith(q) ? 1 : 0.9 - hay.indexOf(q) / 200);
    let i = 0;
    let score = 0;
    for (const ch of q) {
      const j = hay.indexOf(ch, i);
      if (j < 0) {
        score = 0;
        break;
      }
      score += j === 0 || hay[j - 1] === ' ' ? 1 : 0.5;
      i = j + 1;
    }
    best = Math.max(best, (score / q.length) * 0.6);
  }
  return best;
}

export type CommandProps = Omit<React.ComponentProps<'div'>, 'onSelect'> & {
  filter?: (value: string, query: string, keywords?: string[]) => number;
  /** Controlled query. */
  value?: string;
  onValueChange?: (q: string) => void;
  loop?: boolean;
  /** Announced to screen readers when a query matches nothing. */
  emptyAnnouncement?: string;
};

function Command({ className, filter = defaultFilter, value, onValueChange, loop = true, emptyAnnouncement = 'No results', children, ...props }: CommandProps) {
  const [inner, setInner] = React.useState('');
  const query = value ?? inner;
  const [active, setActive] = React.useState<string | null>(null);
  const [visible, setVisible] = React.useState(0);
  const listId = React.useId();
  const root = React.useRef<HTMLDivElement | null>(null);

  const items = React.useCallback(() => [...(root.current?.querySelectorAll<HTMLElement>('[data-slot="command-item"]:not([hidden]):not([aria-disabled="true"])') ?? [])], []);
  const refresh = React.useCallback(() => {
    const list = items();
    setVisible(list.length);
    setActive((cur) => (cur && list.some((el) => el.id === cur) ? cur : (list[0]?.id ?? null)));
  }, [items]);
  React.useLayoutEffect(refresh, [query, refresh]);
  // items that arrive later (async results) or change state refresh the count and the active item
  React.useEffect(() => {
    const el = root.current;
    if (!el || typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(refresh);
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-disabled'] });
    return () => mo.disconnect();
  }, [refresh]);

  const move = (delta: number) => {
    const list = items();
    if (!list.length) return;
    const i = list.findIndex((el) => el.id === active);
    let next = i + delta;
    if (loop) next = (next + list.length) % list.length;
    else next = Math.max(0, Math.min(list.length - 1, next));
    setActive(list[next].id);
    list[next].scrollIntoView({ block: 'nearest' });
  };

  const ctx: Ctx = {
    query,
    setQuery: (q) => {
      if (value === undefined) setInner(q);
      onValueChange?.(q);
    },
    active,
    setActive,
    listId,
    filter,
    visible,
    refresh,
    select: (id) => root.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)?.click(),
  };

  return (
    <CommandCtx.Provider value={ctx}>
      <div
        ref={root}
        data-slot="command"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') (e.preventDefault(), move(1));
          else if (e.key === 'ArrowUp') (e.preventDefault(), move(-1));
          else if (e.key === 'Home' && e.target instanceof HTMLElement && e.target.tagName !== 'INPUT') (e.preventDefault(), setActive(items()[0]?.id ?? null));
          else if (e.key === 'Enter' && active) (e.preventDefault(), ctx.select(active));
        }}
        className={cn('flex w-full flex-col overflow-hidden text-body text-g-ink', className)}
        {...props}
      >
        {children}
        <span role="status" className="sr-only">
          {query.trim() && visible === 0 ? emptyAnnouncement : ''}
        </span>
      </div>
    </CommandCtx.Provider>
  );
}

function CommandInput({ className, placeholder = 'Type a command or search', ...props }: React.ComponentProps<'input'>) {
  const c = useCommand();
  return (
    <div data-slot="command-input-wrapper" className="flex items-center gap-2.5 px-4 shadow-[inset_0_-1px_0_var(--g-line)] glass-transition focus-within:shadow-[inset_0_-1px_0_rgba(var(--g-accent-rgb),0.55)]">
      <Search aria-hidden className="size-4 flex-none text-g-muted" />
      <input
        data-slot="command-input"
        role="combobox"
        aria-expanded="true"
        aria-controls={c.listId}
        aria-activedescendant={c.active ?? undefined}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        value={c.query}
        placeholder={placeholder}
        onChange={(e) => c.setQuery(e.target.value)}
        className={cn('h-12 flex-1 border-0 bg-transparent font-[inherit] text-[14px] text-g-ink outline-none placeholder:text-g-dim focus-visible:outline-none', className)}
        {...props}
      />
    </div>
  );
}

function CommandList({ className, ...props }: React.ComponentProps<'div'>) {
  const c = useCommand();
  return <div data-slot="command-list" id={c.listId} role="listbox" className={cn('max-h-[360px] overflow-y-auto overscroll-contain p-1.5', className)} {...props} />;
}

function CommandEmpty({ className, ...props }: React.ComponentProps<'div'>) {
  const c = useCommand();
  if (c.visible > 0) return null;
  // announced by the status line on Command: a listbox may only hold options and groups
  return <div data-slot="command-empty" aria-hidden className={cn('py-8 text-center text-cap text-g-muted', className)} {...props} />;
}

function CommandGroup({ className, heading, children, ...props }: React.ComponentProps<'div'> & { heading?: React.ReactNode }) {
  const id = React.useId();
  return (
    <div
      data-slot="command-group"
      role="group"
      aria-labelledby={heading ? id : undefined}
      className={cn('[&:not(:has([data-slot=command-item]:not([hidden])))]:hidden', className)}
      {...props}
    >
      {heading ? (
        <div id={id} data-slot="command-group-heading" className="px-2.5 pb-1 pt-2 text-faint uppercase tracking-wider text-g-muted">
          {heading}
        </div>
      ) : null}
      {children}
    </div>
  );
}

export type CommandItemProps = Omit<React.ComponentProps<'div'>, 'onSelect'> & {
  /** Text matched by the filter (defaults to the item's text). */
  value?: string;
  keywords?: string[];
  onSelect?: () => void;
  disabled?: boolean;
  /** Always shown, whatever the query (results that were already searched for, e.g. async). */
  forceMount?: boolean;
};

function CommandItem({ className, value, keywords, onSelect, disabled, forceMount, children, ...props }: CommandItemProps) {
  const c = useCommand();
  const id = React.useId();
  const text = value ?? textOf(children);
  const show = forceMount || c.filter(text, c.query, keywords) > 0;
  const active = c.active === id;
  return (
    <div
      id={id}
      data-slot="command-item"
      role="option"
      aria-selected={active}
      aria-disabled={disabled || undefined}
      hidden={!show}
      data-active={active ? '' : undefined}
      onMouseMove={() => !disabled && c.setActive(id)}
      onClick={() => !disabled && onSelect?.()}
      className={cn(
        'relative flex cursor-default select-none items-center gap-2.5 rounded-input px-2.5 py-2 text-[13px] text-g-ink glass-row',
        'data-[active]:glass-row-hover aria-disabled:opacity-45 [&_svg:not([class*=size-])]:size-4 [&_svg]:text-g-muted',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

function CommandSeparator({ className, ...props }: React.ComponentProps<'div'>) {
  // a listbox may only hold options and groups, so the separator is decorative
  return <div data-slot="command-separator" aria-hidden className={cn('-mx-1.5 my-1.5 h-px bg-g-line', className)} {...props} />;
}

function CommandShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="command-shortcut" className={cn('ms-auto font-mono text-faint tracking-wide text-g-muted', className)} {...props} />;
}

/** Open on a keyboard shortcut (default ⌘K / Ctrl K). */
export function useCommandShortcut(onToggle: () => void, key = 'k') {
  React.useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === key && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onToggle();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onToggle, key]);
}

export type CommandDialogProps = React.ComponentProps<typeof Dialog> & { title?: string; children: React.ReactNode; commandProps?: CommandProps };

function CommandDialog({ title = 'Command palette', children, commandProps, ...props }: CommandDialogProps) {
  return (
    <Dialog {...props}>
      <DialogContent size="md" showCloseButton={false} className="max-w-[560px] self-start rounded-nested sm:mt-[12vh]">
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <Command {...commandProps}>{children}</Command>
      </DialogContent>
    </Dialog>
  );
}

export { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem, CommandSeparator, CommandShortcut, CommandDialog };
