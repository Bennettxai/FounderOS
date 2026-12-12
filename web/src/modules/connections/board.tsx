import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { ConnectionsBlock, type Connection, type ConnectionSection, type ConnectionStateDef } from '@/components/connections';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SheetPanel } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { atLeast, connectionsQuery, testConnection, useMyRole, type Entry } from './api';
import { badgeTone, cardAction, CATEGORIES, CONNECTION_STATES, connectionStatus, lettermark, resolveSlug, summaryLine, type ConnectionState } from './model';
import { ConnectionSheet } from './sheet';

export type BoardSearch = { category?: string; return?: string };

/** The four §6.7 labels, passed in: the block never decides what a state is called. */
const STATES = Object.fromEntries(
  CONNECTION_STATES.map((s) => {
    const st = connectionStatus(s);
    return [s, { label: st.label, tone: badgeTone(st.tone), live: s === 'live' }];
  }),
) as Record<ConnectionState, ConnectionStateDef>;

/** The category filter's items: its value and the label the trigger shows (W03-08). */
const CATEGORY_ITEMS = [{ value: '__all', label: 'Every category' }, ...CATEGORIES.map((c) => ({ value: c, label: c }))];

/**
 * The board (§3.1) on the library's connections block (D21): Core first,
 * your tools, popular ones not set up, then every category. Search and the
 * state chips are the block's; the category select stays a typed search
 * param. Each card is the anchor id=<slug>; /connections#<slug> scrolls to
 * it, focuses it and opens its sheet unless it is Live (onAnchor). Aliases
 * resolve to the slug first. The Fakes on badge is the page's.
 */
export function ConnectionsBoard({ search, onSearch }: { search: BoardSearch; onSearch: (s: BoardSearch) => void }) {
  const q = useQuery(connectionsQuery);
  const role = useMyRole();
  const hash = useLocation({ select: (l) => l.hash });
  const navigate = useNavigate();
  const [open, setOpen] = React.useState<string | null>(null);
  const [testing, setTesting] = React.useState<string | null>(null);

  // An alias takes the slug in the URL; only a slug is an anchor.
  const slug = resolveSlug(hash);
  React.useEffect(() => {
    if (q.data && slug && slug !== hash) void navigate({ to: '.', hash: slug, search: (s) => s, replace: true });
  }, [hash, slug, q.data, navigate]);

  const items = React.useMemo(() => q.data?.items ?? [], [q.data]);
  const bySlug = React.useMemo(() => new Map(items.map((e) => [e.slug, e])), [items]);
  const sections = React.useMemo<ConnectionSection<ConnectionState>[]>(
    () => [
      { id: 'core', title: 'Core', match: (c) => c.category === 'Core' },
      { id: 'yours', title: 'Your tools', match: (c) => c.state !== 'not_set_up' },
      { id: 'popular', title: 'Popular, not set up yet', match: (c) => !!bySlug.get(c.id)?.popular && bySlug.get(c.id)?.kind !== 'catalogue' },
    ],
    [bySlug],
  );

  const openSheet = (s: string) => {
    setOpen(s);
    if (hash !== s) void navigate({ to: '.', hash: s, search: (x) => x, replace: true });
  };

  const act = async (e: Entry) => {
    openSheet(e.slug);
    if (cardAction(e) === 'Test' && atLeast(role, 'manager')) {
      setTesting(e.slug);
      try {
        await testConnection(e.slug);
      } catch {
        // The sheet shows the real error from the check row.
      } finally {
        setTesting(null);
        void q.refetch();
      }
    }
  };

  const connections: Connection<ConnectionState>[] = items
    .filter((e) => !search.category || e.category === search.category)
    .map((e) => ({
      id: e.slug,
      slug: e.slug,
      name: e.name,
      description: e.tagline,
      category: e.category,
      icon: <span aria-hidden>{lettermark(e.name)}</span>,
      state: e.state,
      detail: e.kind === 'catalogue' ? 'No connector yet' : e.detail,
      fake: e.fake,
      action: cardAction(e),
      busy: testing === e.slug,
    }));
  const fakes = q.data?.summary.fakes ?? [];
  // A state chip only for a state some card is in: an empty filter finds nothing.
  const present = CONNECTION_STATES.filter((s) => connections.some((c) => c.state === s));

  return (
    <div className="flex min-h-full">
      <Page className="min-w-0 flex-1" data-module="connections">
        <PageHeader
          title="Connections"
          caption={q.data ? summaryLine(q.data.summary) : undefined}
          actions={
            <>
              {fakes.length ? <Badge tone="warn">Fakes on: {fakes.join(', ')}</Badge> : null}
              {/* `items` lets SelectValue show the chosen item's label, not its value (W03-08: it showed `__all`). */}
              <Select value={search.category ?? '__all'} onValueChange={(v) => onSearch({ ...search, category: v && v !== '__all' ? String(v) : undefined })} items={CATEGORY_ITEMS}>
                <SelectTrigger size="sm" aria-label="Category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all">Every category</SelectItem>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          }
        />
        <PageBody>
          {/* One stable child: the loading grid giving way to the board must not replay PageBody's arrival (W03-05). */}
          <div data-region="connections.board">
            {q.isPending ? (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="connections-loading">
                {Array.from({ length: 12 }, (_, i) => (
                  <Card key={i} padding="md">
                    <Skeleton lines={3} />
                  </Card>
                ))}
              </div>
            ) : q.isError ? (
              <ErrorLine
                live
                action={
                  <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
                    Retry
                  </Button>
                }
              >
                {q.error instanceof Error ? q.error.message : 'Connections failed to load.'}
              </ErrorLine>
            ) : (
              <ConnectionsBlock
                // A new set of chips starts unfiltered, so a chip that left can't stay pressed.
                key={present.join(',')}
                connections={connections}
                states={STATES}
                filterOrder={present}
                onAction={(c) => {
                  const e = bySlug.get(c.id);
                  if (e) void act(e);
                }}
                sections={sections}
                groupBy="category"
                categoryOrder={[...CATEGORIES]}
                categoryTitle="Browse by category"
                anchor={slug === hash ? slug : null}
                onAnchor={(c) => {
                  if (c.state !== 'live') setOpen(c.id);
                }}
                emptyText="No tools match"
              />
            )}
          </div>
        </PageBody>
      </Page>
      <SheetPanel open={!!open} onOpenChange={(o) => !o && setOpen(null)} size="md" title={open ? (bySlug.get(open)?.name ?? 'Connection') : 'Connection'}>
        {open ? <ConnectionSheet slug={open} role={role} returnTo={search.return} /> : null}
      </SheetPanel>
    </div>
  );
}
