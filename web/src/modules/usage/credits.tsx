import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { BarChart } from '@/components/ui/bar-chart';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, type ColumnDef } from '@/components/ui/data-table';
import { DotNumber } from '@/components/ui/dot-number';
import { ErrorLine } from '@/components/ui/error-line';
import { HeroCard } from '@/components/ui/hero-card';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Stat } from '@/components/ui/stat';
import { Muted } from '@/components/ui/typography';
import { setupHrefFor } from '@/modules/connections/public';
import { computeKeys, summaryQuery as computeSummaryQuery } from '@/modules/compute/api';
import { useQuery } from '@tanstack/react-query';
import { refreshCredits, usageKeys, type Credits } from './api';
import { fmtCents, readAgo } from './format';
import { NotSetUp, StaleBadge, ViewStates } from './frame';
import { atLeast, useCredits, useMyRole, useNow, viewState } from './hooks';

type Row = Credits['by_computer'][number];

/** /usage/credits (§3.4): the shared FounderOS Compute balance, hours left, this period, per machine. */
export function CreditsScreen({ sample }: { sample?: boolean }) {
  const qc = useQueryClient();
  const role = useMyRole();
  const canRead = role === null || atLeast(role, 'manager');
  const q = useCredits(sample, canRead);
  // The compute topic refreshes the burn this screen's hours left rest on.
  useQuery({ ...computeSummaryQuery, enabled: canRead && !sample });
  const now = useNow();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const columns = useMemo<ColumnDef<Row, unknown>[]>(
    () => [
      { id: 'label', accessorKey: 'label', header: 'Machine' },
      { id: 'credits', accessorKey: 'credits', header: 'Credits this period', cell: ({ row }) => row.original.credits.toLocaleString() },
    ],
    [],
  );
  if (!canRead) return <Muted data-testid="credits-role">Managers and up see the credit balance.</Muted>;
  const state = viewState(q);
  const c = q.data;
  if (state !== 'ready' || !c) return <ViewStates state={state} error={q.error} onRetry={() => void q.refetch()} />;
  if (c.state === 'not_set_up') {
    // W04 (W11 §6 row 12): the tab keeps its layout, every card Not configured with its Set up link.
    const setup = setupHrefFor('miosa');
    return (
      <div className="flex flex-col gap-4" data-testid="usage-credits" data-depends="miosa">
        <NotSetUp slug="miosa" what="Credits come from FounderOS Compute." />
        <HeroCard data-region="usage.credits.hero" label="Credits" value={null} state="unconfigured" setupHref={setup} />
        <div className="grid gap-4 md:grid-cols-2" data-region="usage.credits.stats">
          <Stat
            label="Hours left"
            value={null}
            source="the balance against the known burn of running machines"
            state="unconfigured"
            missing="FounderOS Compute"
            setupHref={setup}
            variant="card"
          />
          <Stat label="Rate" value={null} source="FounderOS Compute's rate" state="unconfigured" missing="FounderOS Compute" setupHref={setup} variant="card" />
        </div>
        <Card data-region="usage.credits.period">
          <BarChart
            label="This period: compute against AI credits"
            data={[]}
            x="x"
            series={[
              { key: 'compute', label: 'Compute credits' },
              { key: 'ai', label: 'AI credits' },
            ]}
            height={180}
            state="unconfigured"
            setupHref={setup}
          />
        </Card>
        <Card data-region="usage.credits.machines">
          <DataTable
            caption="Credits this period by machine"
            columns={columns}
            data={[]}
            getRowId={(r) => r.computer_id ?? 'none'}
            emptyText="Machines show here once FounderOS Compute is set up."
          />
        </Card>
      </div>
    );
  }
  const read = readAgo(c.polled_at, now);
  const period = c.period;
  return (
    <div className="flex flex-col gap-4" data-testid="usage-credits" data-depends="miosa">
      <div className="flex flex-wrap items-center gap-2">
        {c.state === 'fake' ? (
          <Badge tone="warn" variant="outline">
            Fake
          </Badge>
        ) : null}
        {c.stale && read ? <StaleBadge ago={read} /> : read ? <Muted>Read {read} ago</Muted> : null}
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !!sample}
          data-testid="credits-refresh"
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await refreshCredits();
              await qc.invalidateQueries({ queryKey: usageKeys.credits });
              await qc.invalidateQueries({ queryKey: computeKeys.summary });
            } catch (e) {
              setErr(e instanceof Error ? e.message : 'Reading failed.');
            } finally {
              setBusy(false);
            }
          }}
        >
          <RotateCw /> Refresh
        </Button>
      </div>
      {c.state === 'error' ? (
        <ErrorLine align="start" data-testid="credits-error">
          FounderOS Compute didn't answer: {c.error?.message ?? 'no reason given'}
        </ErrorLine>
      ) : null}
      {err ? <ErrorLine live>{err}</ErrorLine> : null}
      <HeroCard
        data-region="usage.credits.hero"
        label="Credits"
        value={c.balance_credits}
        caption={
          c.approx_cents !== null
            ? `about ${fmtCents(c.approx_cents)}${c.expires_at ? `, expires ${new Date(c.expires_at).toLocaleDateString()}` : ''}`
            : "The balance wasn't reported"
        }
        figure={c.balance_credits !== null ? <DotNumber value={c.balance_credits} label="Credits" size="auto" max={6} /> : undefined}
      />
      <div className="grid gap-4 md:grid-cols-2" data-region="usage.credits.stats">
        <Stat
          label="Hours left"
          value={c.hours_left !== null ? `${Math.floor(c.hours_left)} h` : null}
          source="the balance against the known burn of running machines"
          variant="card"
          setupHref={setupHrefFor('miosa')}
        />
        <Stat label="Rate" value={`1 credit = ${c.cents_per_credit} cent${c.cents_per_credit === 1 ? '' : 's'}`} source={c.cents_per_credit_source} variant="card" />
      </div>
      <Card data-region="usage.credits.period">
        <BarChart
          label="This period: compute against AI credits"
          data={[{ x: 'This period', compute: period.compute_credits, ai: period.ai_credits }]}
          x="x"
          series={[
            { key: 'compute', label: 'Compute credits' },
            { key: 'ai', label: 'AI credits' },
          ]}
          height={180}
          emptyText="This period's use wasn't reported"
        />
      </Card>
      <Card data-region="usage.credits.machines">
        <DataTable
          caption="Credits this period by machine"
          columns={columns}
          data={c.by_computer}
          getRowId={(r) => r.computer_id ?? 'none'}
          emptyText="No machine used credits this period"
        />
      </Card>
      <Alert tone="accent" data-testid="credits-shared">
        <AlertDescription>These credits are shared by every workspace on this FounderOS install.</AlertDescription>
      </Alert>
      <ItemGroup divided>
        {c.unmapped_credits !== null ? (
          <Item data-testid="credits-outside">
            <ItemContent>
              <ItemTitle>Outside FounderOS</ItemTitle>
              <ItemDescription>{c.unmapped_credits.toLocaleString()} credits used by machines in no workspace.</ItemDescription>
            </ItemContent>
          </Item>
        ) : null}
        <Item>
          <ItemContent>
            <ItemTitle>Rate</ItemTitle>
            <ItemDescription>{c.cents_per_credit_source}</ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
    </div>
  );
}
