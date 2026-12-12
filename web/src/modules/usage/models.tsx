import { useMemo } from 'react';
import { Card } from '@/components/ui/card';
import { DataTable, type ColumnDef } from '@/components/ui/data-table';
import { Donut } from '@/components/ui/donut';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { StackedBar } from '@/components/ui/stacked-bar';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Muted, Small } from '@/components/ui/typography';
import { useConnection } from '@/modules/connections/public';
import type { LLM } from './api';
import { bucketLabel, fmtCents, fmtMoney } from './format';
import { NotSetUp, ViewStates } from './frame';
import { useLLM, viewState, type UsageSearch } from './hooks';

type Row = LLM['rows'][number];
const n = (v: number | null | undefined) => (v === null || v === undefined ? 'Not reported' : v.toLocaleString());

/** /usage/models (§3.5): tokens over time, cost by model, use by agent. */
export function ModelsScreen({ search }: { search: UsageSearch }) {
  const conn = useConnection('llm');
  const byModel = useLLM(search, 'model');
  const byAgent = useLLM(search, 'agent');
  const agentColumns = useMemo<ColumnDef<Row, unknown>[]>(
    () => [
      { id: 'label', accessorKey: 'label', header: 'Agent' },
      { id: 'calls', accessorKey: 'calls', header: 'Calls' },
      { id: 'in', header: 'Tokens in', cell: ({ row }) => n(row.original.tokens_in) },
      { id: 'out', header: 'Tokens out', cell: ({ row }) => n(row.original.tokens_out) },
      { id: 'cost', header: 'Cost', cell: ({ row }) => fmtMoney({ cents: row.original.cents, unknown_count: row.original.unknown_count }) },
    ],
    [],
  );
  const state = viewState(byModel);
  const d = byModel.data;
  const notSet = !search.sample && !conn.isLoading && conn.state === 'not_set_up';
  return (
    <div className="flex flex-col gap-4" data-testid="usage-models">
      {notSet ? (
        <div data-depends="llm">
          <NotSetUp slug="llm" what="Models run once a provider is set up. Past use still shows here." />
        </div>
      ) : null}
      {state !== 'ready' || !d ? (
        <ViewStates state={state} error={byModel.error} onRetry={() => void byModel.refetch()} />
      ) : (
        // W04 (W11 §6 row 13): with nothing used the three cards keep their places, each with its own empty state.
        <>
          <Card data-region="usage.models.chart">
            <StackedBar
              label="Tokens in, out and cached"
              data={d.buckets.map((b) => ({ x: bucketLabel(b.start, d.bucket), in: b.tokens_in, out: b.tokens_out, cached: b.tokens_cached }))}
              x="x"
              series={[
                { key: 'in', label: 'Tokens in' },
                { key: 'out', label: 'Tokens out' },
                { key: 'cached', label: 'Cached' },
              ]}
              yFormat={(v) => v.toLocaleString()}
              state={d.rows.length ? 'ready' : 'empty'}
              emptyText="No model was used in this period."
            />
          </Card>
          <Card data-region="usage.models.table">
            <div className="flex flex-wrap items-start gap-6">
              {d.rows.some((r) => r.known_cents > 0) ? (
                <Donut
                  label="Cost share by model"
                  segments={d.rows.filter((r) => r.known_cents > 0).map((r) => ({ id: r.key ?? 'none', label: r.label, value: r.known_cents }))}
                  centre={<Small>{fmtMoney(d.total)}</Small>}
                />
              ) : null}
              <Table data-testid="usage-models-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>Model</TableHead>
                    <TableHead>Calls</TableHead>
                    <TableHead>Tokens in</TableHead>
                    <TableHead>Tokens out</TableHead>
                    <TableHead>Cached</TableHead>
                    <TableHead>Cost</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d.rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6}>
                        <Muted>No model was used in this period.</Muted>
                      </TableCell>
                    </TableRow>
                  ) : null}
                  {d.rows.map((r) => (
                    <TableRow key={r.key ?? 'none'}>
                      <TableCell>{r.label}</TableCell>
                      <TableCell>{r.calls.toLocaleString()}</TableCell>
                      <TableCell>{n(r.tokens_in)}</TableCell>
                      <TableCell>{n(r.tokens_out)}</TableCell>
                      <TableCell>{n(r.tokens_cached)}</TableCell>
                      <TableCell>
                        {r.key && d.unpriced_models.includes(r.key) && r.cents === null ? (
                          <Muted data-testid="usage-price-not-set">Price not set</Muted>
                        ) : r.cents === null ? (
                          'Not reported'
                        ) : (
                          `${fmtCents(r.cents)}${r.unknown_count ? `, Price not set for ${r.unknown_count}` : ''}`
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </Card>
          <Card data-region="usage.models.agents">
            {byAgent.data ? (
              <DataTable
                caption="Model use by agent"
                columns={agentColumns}
                data={byAgent.data.rows}
                getRowId={(r) => r.key ?? 'none'}
                emptyText="No agent used a model this period"
              />
            ) : (
              <ViewStates state={viewState(byAgent)} error={byAgent.error} />
            )}
          </Card>
        </>
      )}
      <ItemGroup>
        <Item>
          <ItemContent>
            <ItemTitle>Studio workers</ItemTitle>
            <ItemDescription>{d?.note ?? "Studio workers use a Claude subscription. Their tokens aren't counted here."}</ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
    </div>
  );
}
