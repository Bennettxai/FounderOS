'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SearchInput } from '@/components/ui/input-group';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';

/**
 * Connections block (SPEC §15.2, D20, D21): every tool shows its honest state.
 * State labels and tones come in as props: the block never decides what
 * "connected" means. FounderOS uses Live, Key saved, Error and Not set up.
 *
 * Each card is an anchor (id = slug), so `/connections#<slug>` scrolls to it,
 * focuses it and calls `onAnchor`; what happens next (opening a sheet) is the app's.
 */
export type ConnectionStateDef = {
  label: string;
  tone: 'neutral' | 'accent' | 'ok' | 'warn' | 'err';
  /** Live states breathe. */
  live?: boolean;
  /** The card's default action label in this state, e.g. "Set up". Leave out when the state has none. */
  action?: string;
};

export type Connection<S extends string = string> = {
  id: string;
  /** The anchor: the card's DOM id, so a `#<slug>` link lands on it. Defaults to `id`. */
  slug?: string;
  name: string;
  description?: string;
  category?: string;
  icon?: React.ReactNode;
  state: S;
  /** Extra line under the description, e.g. "Last sync 2 min ago". */
  detail?: string;
  /** Runs on a fake (a stand-in service), shown apart from the state. A string also says why, on the card. */
  fake?: boolean | string;
  /** Overrides the state's action label. `null` shows no action (catalogue-only entries). */
  action?: string | null;
  /** The action is running (e.g. a test): the button spins and blocks clicks. */
  busy?: boolean;
};

export type ConnectionSection<S extends string = string> = {
  id: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** The first section that matches takes the card; a card shows once. */
  match: (connection: Connection<S>) => boolean;
  /** Shown when nothing matches. Leave out to hide the section while it is empty. */
  emptyText?: string;
};

export type ConnectionsLabels = {
  /** The fake badge, default "Fake". */
  fake?: string;
  /** The search field's label and placeholder, default "Search tools". */
  search?: string;
  /** The state filter's label, default "Filter by state". */
  filter?: string;
  /** Under the empty title, default "Clear the search or the filters." */
  emptyHint?: string;
  /** The group for cards with no category, default "Other". */
  uncategorised?: string;
};

export type ConnectionsBlockProps<S extends string> = {
  connections: Connection<S>[];
  /** Every state the data can be in, with its label, tone and action. Required. */
  states: Record<S, ConnectionStateDef>;
  /** Called by a card's action. Without it, cards show no action. */
  onAction?: (connection: Connection<S>) => void;
  /** Filter chips in this order (defaults to the keys of `states`). */
  filterOrder?: S[];
  title?: React.ReactNode;
  emptyText?: string;
  /** Headed groups, in order. Cards no section takes fall through to `groupBy`. */
  sections?: ConnectionSection<S>[];
  /** Group the remaining cards by `category`. */
  groupBy?: 'category';
  /** Category order for `groupBy`; unlisted categories follow in data order, uncategorised last. */
  categoryOrder?: string[];
  /** A heading over the category groups, e.g. "Browse by category". */
  categoryTitle?: React.ReactNode;
  /** Category groups fold open and shut (open to start). Default true. */
  collapsibleCategories?: boolean;
  /**
   * The current anchor (no `#`), when the app owns the URL. Routers that use
   * pushState don't fire `hashchange`, so pass the router's hash here.
   * Leave it out and the block follows `window.location.hash`.
   */
  anchor?: string | null;
  /** Prefix for card ids, if slugs could clash with other ids on the page. */
  anchorPrefix?: string;
  /** After an anchor's card is scrolled to and focused. Fires once per anchor. */
  onAnchor?: (connection: Connection<S>) => void;
  labels?: ConnectionsLabels;
  className?: string;
};

type CategoryGroup<S extends string> = { category: string; items: Connection<S>[] };

function readHash(): string | null {
  const raw = window.location.hash.slice(1);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function byCategory<S extends string>(items: Connection<S>[], order: string[] | undefined, other: string): CategoryGroup<S>[] {
  const map = new Map<string, Connection<S>[]>();
  for (const name of order ?? []) map.set(name, []);
  const none: Connection<S>[] = [];
  for (const c of items) {
    if (!c.category) none.push(c);
    else {
      if (!map.has(c.category)) map.set(c.category, []);
      map.get(c.category)!.push(c);
    }
  }
  const groups = [...map].map(([category, list]) => ({ category, items: list }));
  if (none.length) groups.push({ category: other, items: none });
  return groups.filter((g) => g.items.length);
}

export function ConnectionsBlock<S extends string>({
  connections,
  states,
  onAction,
  filterOrder,
  title,
  emptyText = 'No tools match.',
  sections,
  groupBy,
  categoryOrder,
  categoryTitle,
  collapsibleCategories = true,
  anchor,
  anchorPrefix = '',
  onAnchor,
  labels,
  className,
}: ConnectionsBlockProps<S>) {
  const uid = React.useId();
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<string[]>([]);
  const [closed, setClosed] = React.useState<ReadonlySet<string>>(() => new Set());
  const [hash, setHash] = React.useState<string | null>(null);
  const handled = React.useRef<string | null>(null);
  const onAnchorRef = React.useRef(onAnchor);
  React.useEffect(() => {
    onAnchorRef.current = onAnchor;
  });

  const order = filterOrder ?? (Object.keys(states) as S[]);
  const counts = React.useMemo(() => Object.fromEntries(order.map((s) => [s, connections.filter((c) => c.state === s).length])), [connections, order]);
  const shown = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return connections.filter(
      (c) => (!filter.length || filter.includes(c.state)) && (!q || `${c.name} ${c.description ?? ''} ${c.category ?? ''} ${c.slug ?? ''}`.toLowerCase().includes(q)),
    );
  }, [connections, filter, query]);

  const grouped = sections?.length || groupBy;
  const layout = React.useMemo(() => {
    const taken = (sections ?? []).map((s) => ({ section: s, items: [] as Connection<S>[] }));
    const rest: Connection<S>[] = [];
    for (const c of shown) {
      const home = taken.find((t) => t.section.match(c));
      if (home) home.items.push(c);
      else rest.push(c);
    }
    const categories = groupBy === 'category' ? byCategory(rest, categoryOrder, labels?.uncategorised ?? 'Other') : [];
    return { taken, rest, categories };
  }, [shown, sections, groupBy, categoryOrder, labels?.uncategorised]);

  const anchorOf = React.useCallback((c: Connection<S>) => `${anchorPrefix}${c.slug ?? c.id}`, [anchorPrefix]);

  // Follow the URL hash unless the app passes the anchor itself.
  React.useEffect(() => {
    if (anchor !== undefined) return;
    const read = () => setHash(readHash());
    read();
    window.addEventListener('hashchange', read);
    window.addEventListener('popstate', read);
    return () => {
      window.removeEventListener('hashchange', read);
      window.removeEventListener('popstate', read);
    };
  }, [anchor]);
  const target = anchor !== undefined ? (anchor ? anchor.replace(/^#/, '') : null) : hash;

  // Land on the anchor's card: clear filters that hide it, open its category, then scroll, focus and report.
  React.useEffect(() => {
    if (!target) {
      handled.current = null;
      return;
    }
    if (handled.current === target) return;
    const c = connections.find((x) => anchorOf(x) === target);
    if (!c) return; // the data may not have arrived yet
    if (!shown.includes(c)) {
      setFilter([]);
      setQuery('');
      return;
    }
    if (collapsibleCategories && layout.rest.includes(c)) {
      const group = layout.categories.find((g) => g.items.includes(c));
      if (group && closed.has(group.category)) {
        setClosed((prev) => {
          const next = new Set(prev);
          next.delete(group.category);
          return next;
        });
        return;
      }
    }
    const el = document.getElementById(target);
    if (!el) return;
    handled.current = target;
    el.scrollIntoView({ block: 'center' });
    el.focus({ preventScroll: true });
    onAnchorRef.current?.(c);
  }, [target, connections, shown, layout, closed, collapsibleCategories, anchorOf]);

  const H = (title ? 'h3' : 'h2') as 'h2' | 'h3';
  // category headings sit under the category title when there is one, else beside the sections
  const CatH = (categoryTitle ? (title ? 'h4' : 'h3') : H) as 'h2' | 'h3' | 'h4';
  const fakeLabel = labels?.fake ?? 'Fake';
  const searchLabel = labels?.search ?? 'Search tools';

  const card = (c: Connection<S>) => {
    const st = states[c.state];
    const action = c.action === null ? null : (c.action ?? st.action ?? null);
    return (
      <Card
        key={c.id}
        id={anchorOf(c)}
        tabIndex={-1}
        padding="md"
        data-slug={c.slug ?? c.id}
        data-state={c.state}
        data-fake={c.fake ? '' : undefined}
        className="flex scroll-mt-24 flex-col outline-none focus-visible:glass-focus"
      >
        {/* the header wraps: when the name and the state badge don't fit side by side, the badge drops under the name (L-W02-3) */}
        <CardHeader className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-[1_1_auto] items-center gap-3">
            {c.icon ? <span className="glass-well flex size-9 flex-none items-center justify-center rounded-[10px] text-g-muted [&_svg]:size-4">{c.icon}</span> : null}
            <CardTitle className="min-w-0 truncate" title={c.name}>
              {c.name}
            </CardTitle>
          </div>
          <CardAction className="ms-auto inline-flex flex-wrap items-center gap-1.5">
            <Badge tone={st.tone} live={st.live} dot={!st.live && st.tone !== 'neutral'} variant={st.tone === 'neutral' ? 'outline' : 'default'}>
              {st.label}
            </Badge>
            {c.fake ? (
              <Badge tone="warn" variant="outline" data-slot="connection-fake">
                {fakeLabel}
              </Badge>
            ) : null}
          </CardAction>
        </CardHeader>
        <CardContent className="flex-1">
          {c.description ? <CardDescription>{c.description}</CardDescription> : null}
          {c.detail ? <p className="m-0 mt-2 text-faint text-g-muted">{c.detail}</p> : null}
          {typeof c.fake === 'string' && c.fake ? <p className="m-0 mt-2 text-faint text-g-warn">{c.fake}</p> : null}
        </CardContent>
        {action && onAction ? (
          <CardFooter>
            <Button size="sm" busy={c.busy} variant={st.tone === 'err' ? 'default' : st.tone === 'neutral' ? 'primary' : 'outline'} onClick={() => onAction(c)}>
              {action}
            </Button>
          </CardFooter>
        ) : null}
      </Card>
    );
  };
  const grid = (list: Connection<S>[]) => <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{list.map(card)}</div>;

  const categoryGroup = (g: CategoryGroup<S>) => {
    const headId = `${uid}-cat-${g.category}`;
    if (!collapsibleCategories) {
      return (
        <div key={g.category} role="group" aria-labelledby={headId} data-category={g.category} className="flex flex-col gap-3">
          <CatH id={headId} className="m-0 text-body font-medium text-g-ink">
            {g.category}
          </CatH>
          {grid(g.items)}
        </div>
      );
    }
    const open = !closed.has(g.category);
    return (
      <Collapsible
        key={g.category}
        open={open}
        onOpenChange={(o) =>
          setClosed((prev) => {
            const next = new Set(prev);
            if (o) next.delete(g.category);
            else next.add(g.category);
            return next;
          })
        }
        data-category={g.category}
      >
        <CatH className="m-0">
          <CollapsibleTrigger render={<Button size="sm" variant="ghost" className="group/cat justify-start" />}>
            <ChevronDown
              aria-hidden
              className="transition-[rotate] duration-[var(--dur-overlay)] [transition-timing-function:var(--ease-spring)] -rotate-90 group-data-[panel-open]/cat:rotate-0"
            />
            {g.category}
            <span className="text-faint text-g-muted">{g.items.length}</span>
          </CollapsibleTrigger>
        </CatH>
        <CollapsibleContent className="pt-3">{grid(g.items)}</CollapsibleContent>
      </Collapsible>
    );
  };

  const sectionShell = (id: string, heading: React.ReactNode, description: React.ReactNode | undefined, body: React.ReactNode) => {
    const headId = `${uid}-sec-${id}`;
    return (
      <section key={id} aria-labelledby={headId} data-section={id} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <H id={headId} className="m-0 text-card-title font-light text-g-ink">
            {heading}
          </H>
          {description ? <p className="m-0 text-cap text-g-muted">{description}</p> : null}
        </div>
        {body}
      </section>
    );
  };

  const empty = (
    <Empty inline>
      <EmptyHeader>
        <EmptyTitle>{emptyText}</EmptyTitle>
        <EmptyDescription>{labels?.emptyHint ?? 'Clear the search or the filters.'}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );

  return (
    <section data-slot="connections" className={['flex flex-col gap-5', className].filter(Boolean).join(' ')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {title ? <h2 className="m-0 text-section font-light text-g-ink">{title}</h2> : <span />}
        <SearchInput className="w-full max-w-64" value={query} onValueChange={setQuery} placeholder={searchLabel} aria-label={searchLabel} />
      </div>
      <ToggleGroup variant="chips" multiple value={filter} onValueChange={setFilter} aria-label={labels?.filter ?? 'Filter by state'}>
        {order.map((s) => (
          <ToggleGroupItem key={s} value={s} count={counts[s]}>
            {states[s].label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {!shown.length ? (
        empty
      ) : !grouped ? (
        grid(shown)
      ) : (
        <div className="flex flex-col gap-8">
          {layout.taken.map(({ section, items }) =>
            items.length || section.emptyText
              ? sectionShell(section.id, section.title, section.description, items.length ? grid(items) : <p className="m-0 text-cap text-g-muted">{section.emptyText}</p>)
              : null,
          )}
          {layout.categories.length ? (
            categoryTitle ? (
              sectionShell('categories', categoryTitle, undefined, <div className="flex flex-col gap-3">{layout.categories.map(categoryGroup)}</div>)
            ) : (
              <div className="flex flex-col gap-3">{layout.categories.map(categoryGroup)}</div>
            )
          ) : groupBy !== 'category' && layout.rest.length ? (
            grid(layout.rest)
          ) : null}
        </div>
      )}
    </section>
  );
}
