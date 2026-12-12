import { Outlet, useLocation, useNavigate } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, RotateCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { SampleBadge } from '@/components/ui/sample-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import type { PeriodKind } from './api';
import { isoDay, parseDay, stepPeriod, today } from './format';
import { atLeast, useFollowCompute, useMyRole, type UsageSearch } from './hooks';
import { RawReadingSheet } from '@/modules/burn/raw-reading';

export const USAGE_TABS = [
  { id: 'overview', label: 'Overview', href: '/usage' },
  { id: 'spend', label: 'Spend', href: '/usage/spend' },
  { id: 'budgets', label: 'Budgets', href: '/usage/budgets' },
  { id: 'credits', label: 'Credits', href: '/usage/credits' },
  { id: 'models', label: 'Models', href: '/usage/models' },
  { id: 'billing', label: 'Billing', href: '/usage/billing' },
] as const;

export type UsageTab = (typeof USAGE_TABS)[number]['id'];

export function tabForPath(path: string): UsageTab {
  const seg = path.replace(/\/+$/, '').split('/')[2];
  return (USAGE_TABS.find((t) => t.id === seg)?.id ?? 'overview') as UsageTab;
}

/** The period bar (§3): Day, Week from Monday, Month; previous and next; a date. */
export function PeriodBar({ search, onSearch }: { search: UsageSearch; onSearch: (s: UsageSearch) => void }) {
  const kind: PeriodKind = search.period ?? 'month';
  const at = search.at ?? today();
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="usage-period">
      <ToggleGroup aria-label="Period" value={[kind]} onValueChange={(v: unknown[]) => v[0] && onSearch({ ...search, period: v[0] as PeriodKind })}>
        <ToggleGroupItem value="day">Day</ToggleGroupItem>
        <ToggleGroupItem value="week">Week</ToggleGroupItem>
        <ToggleGroupItem value="month">Month</ToggleGroupItem>
      </ToggleGroup>
      <Button size="icon-sm" variant="ghost" aria-label="Previous period" onClick={() => onSearch({ ...search, at: stepPeriod(kind, at, -1) })}>
        <ChevronLeft />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Next period" onClick={() => onSearch({ ...search, at: stepPeriod(kind, at, 1) })}>
        <ChevronRight />
      </Button>
      <DatePicker aria-label="A date in the period" value={parseDay(at)} onValueChange={(d) => d && onSearch({ ...search, at: isoDay(d) })} />
    </div>
  );
}

/**
 * The Usage frame (§3): six route tabs, the period bar on every tab but
 * Billing, the sample badge behind ?sample=1, and the tab's screen.
 */
export function UsageFrame({ search, onSearch }: { search: UsageSearch; onSearch: (s: UsageSearch) => void }) {
  const path = useLocation({ select: (l) => l.pathname });
  const navigate = useNavigate();
  const active = tabForPath(path);
  const role = useMyRole();
  useFollowCompute();
  const member = role !== null && !atLeast(role, 'manager');
  const admin = atLeast(role, 'admin');
  const overview = active === 'overview';
  // W04: on Overview, GladOS's 7 d · 30 d control and Raw reading replace the period bar.
  const burnActions =
    overview && admin && !search.sample ? (
      <div className="flex items-center gap-2" data-testid="usage-burn-actions">
        <ToggleGroup aria-label="Burn window" value={[search.window ?? '7d']} onValueChange={(v: unknown[]) => v[0] && onSearch({ ...search, window: v[0] as '7d' | '30d' })}>
          <ToggleGroupItem value="7d">7 d</ToggleGroupItem>
          <ToggleGroupItem value="30d">30 d</ToggleGroupItem>
        </ToggleGroup>
        <Button size="sm" variant="outline" onClick={() => onSearch({ ...search, raw: 'rows' })} data-testid="usage-raw-reading">
          Raw reading
        </Button>
      </div>
    ) : null;
  return (
    <Page data-module="usage">
      <PageHeader
        title={member ? 'Your spend' : 'Usage'}
        caption={
          overview && admin
            ? 'Claude Code · Codex · local transcripts and pushes · no paid calls'
            : 'What the workspace spends, in money and credits: by agent, computer, module, person and kind.'
        }
        actions={
          search.sample || burnActions ? (
            <>
              {search.sample ? <SampleBadge data-testid="usage-sample" /> : null}
              {burnActions}
            </>
          ) : undefined
        }
        data-layout="usage.header"
        data-region="usage.header"
      />
      <PageBody>
        <Tabs
          value={active}
          onValueChange={(v) =>
            void navigate({
              to: USAGE_TABS.find((t) => t.id === v)?.href ?? '/usage',
              search: (s) => s,
            })
          }
        >
          {/* Route tabs: arrows move focus, Enter or Space opens (v1.0.0 tabs activate on focus by default). */}
          <TabsList activateOnFocus={false}>
            {USAGE_TABS.map((t) => (
              <TabsTrigger key={t.id} value={t.id}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {/* display: contents keeps the grid as it was; coming back from Billing doesn't replay PageBody's arrival (W03-05). */}
        <div className="contents">{active !== 'billing' && !(overview && admin && !search.sample) ? <PeriodBar search={search} onSearch={onSearch} /> : null}</div>
        <Outlet />
      </PageBody>
      {admin && !search.sample ? <RawReadingSheet tab={search.raw} onTab={(t) => onSearch({ ...search, raw: t })} onClose={() => onSearch({ ...search, raw: undefined })} /> : null}
    </Page>
  );
}

/** Loading, error with Retry, or the empty ledger (§3 States). */
export function ViewStates({ state, error, onRetry, empty }: { state: 'loading' | 'error' | 'ready'; error?: Error | null; onRetry?: () => void; empty?: boolean }) {
  if (state === 'loading') {
    return (
      <div className="flex flex-col gap-3" data-testid="usage-loading">
        <Skeleton shape="input" />
        <Skeleton shape="input" />
      </div>
    );
  }
  if (state === 'error') {
    return (
      <ErrorLine
        align="start"
        data-testid="usage-error"
        action={
          onRetry ? (
            <Button size="sm" variant="ghost" onClick={onRetry}>
              <RotateCw /> Retry
            </Button>
          ) : undefined
        }
      >
        {error?.message ?? 'Loading failed.'}
      </ErrorLine>
    );
  }
  if (empty) {
    return (
      <Empty data-testid="usage-empty">
        <EmptyHeader>
          <EmptyTitle>No spend recorded yet</EmptyTitle>
          <EmptyDescription>Usage shows here as soon as an agent, computer or job spends.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return null;
}

/** Not set up for one source, with its Set up link (§3 States). */
export function NotSetUp({ slug, what }: { slug: string; what: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={`usage-not-set-up-${slug}`}>
      <Badge variant="outline">Not set up</Badge>
      <Muted>{what}</Muted>
      <SetupLink slug={slug} />
    </div>
  );
}

/** "Read 2 h ago" when a pulled source is over an hour old (§3 States). */
export function StaleBadge({ ago }: { ago: string }) {
  return (
    <Badge tone="warn" variant="outline" data-testid="usage-stale">
      Read {ago} ago
    </Badge>
  );
}
