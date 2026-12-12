import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Card } from '@/components/ui/card';
import { DataTable, DataTableColumnHeader, type ColumnDef } from '@/components/ui/data-table';
import { ErrorLine } from '@/components/ui/error-line';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useScreenContext } from '@/modules/agents/public';
import { skillsQuery, type SkillSummary } from './api';
import { SkillsPage } from './frame';
import { IndexState, SkillStatusBadge, when } from './states';
import { SkillsEmpty } from './tree/screen';

type Row = SkillSummary & { placement: string };

/** `/skills?view=list` (§3.2): the library list. */
export function SkillsListScreen() {
  const q = useQuery(skillsQuery({ status: 'all' }));
  const navigate = useNavigate();
  const [unusedOnly, setUnusedOnly] = React.useState(false);
  const rows: Row[] = React.useMemo(
    () => (q.data ?? []).map((s) => ({ ...s, placement: `${s.domain} / ${s.group}` })).filter((s) => !unusedOnly || s.agents_count === 0),
    [q.data, unusedOnly],
  );
  const all = q.data ?? [];
  useScreenContext({
    title: 'Skills list',
    summary: `Skills: ${all.length} in the registry, ${all.filter((s) => s.agents_count > 0).length} linked, ${all.filter((s) => s.agents_count === 0).length} unused, ${all.filter((s) => s.status === 'draft').length} drafts.`,
    selectedIds: [],
    quickActions: [{ label: 'Which skills are unused?', prompt: 'Which skills are unused?' }],
  });
  const columns: ColumnDef<Row, unknown>[] = [
    { accessorKey: 'name', header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />, cell: ({ row }) => <span className="font-medium">{row.original.name}</span> },
    { accessorKey: 'placement', header: 'Domain / Group' },
    { accessorKey: 'status', header: 'Status', cell: ({ row }) => <SkillStatusBadge status={row.original.status} /> },
    { accessorKey: 'version', header: 'Version', cell: ({ row }) => <code className="font-mono text-faint">{row.original.version}</code> },
    { accessorKey: 'agents_count', header: ({ column }) => <DataTableColumnHeader column={column} title="Agents" numeric /> },
    { accessorKey: 'runs_30d', header: ({ column }) => <DataTableColumnHeader column={column} title="Runs, 30 d" numeric /> },
    { accessorKey: 'last_run_at', header: 'Last run', cell: ({ row }) => when(row.original.last_run_at) },
    { accessorKey: 'oe_state', header: 'Indexed', cell: ({ row }) => <IndexState state={row.original.oe_state} compact /> },
  ];
  const groups = [...new Set(all.map((s) => `${s.domain} / ${s.group}`))].sort();
  return (
    <SkillsPage view="list">
      {q.isPending ? (
        <Card>
          <Skeleton lines={6} />
        </Card>
      ) : q.error ? (
        <ErrorLine
          action={
            <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
              Retry
            </Button>
          }
        >
          {q.error.message}
        </ErrorLine>
      ) : !all.length ? (
        <SkillsEmpty testId="skills-list-empty" />
      ) : (
        <Card className="p-4" data-testid="skills-list">
          <DataTable
            columns={columns}
            data={rows}
            caption="Skills in the registry"
            searchColumn="name"
            searchPlaceholder="Search skills"
            filters={[
              { column: 'placement', title: 'Group', options: groups.map((g) => ({ value: g, label: g })) },
              {
                column: 'status',
                title: 'Status',
                options: [
                  { value: 'live', label: 'Live' },
                  { value: 'draft', label: 'Draft' },
                  { value: 'archived', label: 'Archived' },
                ],
              },
            ]}
            toolbarEnd={
              <Switch checked={unusedOnly} onCheckedChange={setUnusedOnly} data-testid="skills-unused-only">
                Unused only
              </Switch>
            }
            getRowId={(r) => r.slug}
            onRowClick={(r) => void navigate({ to: '/skills/$slug', params: { slug: r.slug } })}
            emptyText="No skill matches."
            pageSize={50}
          />
        </Card>
      )}
    </SkillsPage>
  );
}
