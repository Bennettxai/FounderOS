import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Bar } from '@/components/ui/bar';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Small } from '@/components/ui/typography';
import { OE_SLUG, coverageQuery, deptUuid, type BrainState, type CoverageItem } from '../api';
import { MappingCell, useMappingEdit } from '../mapping';

const figure = (v: number | null) => (v === null ? 'Not reported' : v.toLocaleString('en-US'));

function Reads({ reads }: { reads: CoverageItem['reads'] }) {
  if (!reads.length) return <Small>None yet</Small>;
  const top = reads.slice(0, 5);
  const max = Math.max(1, ...top.map((r) => r.runs_30d));
  return (
    <span className="flex min-w-0 flex-col gap-1">
      {top.map((r) => (
        <span key={r.oe_node} className="flex min-w-0 items-center gap-2">
          <Small className="w-24 truncate">{r.oe_node}</Small>
          <Bar className="w-16" size="sm" showLabel={false} label={`${r.oe_node}, runs in 30 days`} value={r.runs_30d} max={max} />
        </span>
      ))}
    </span>
  );
}

/**
 * Coverage (§7 row 4, W06-21's rows): one row per department: its mapped
 * brain folder (the owner maps or remaps it here), files, files changed in 7
 * days, agents, skills and the folders its skills read. A count whose read
 * failed is "Not reported", never 0. Filtered to the focused department.
 */
export const CoverageSection = React.memo(function CoverageSection({ state, deptId }: { state: BrainState | undefined; deptId: string | null }) {
  const q = useQuery({ ...coverageQuery, enabled: !!state });
  const { canEdit, mapping, save } = useMappingEdit();
  const [error, setError] = React.useState<string | null>(null);
  const rows = React.useMemo(() => (q.data?.items ?? []).filter((r) => !deptId || r.department_id === deptUuid(deptId)), [q.data, deptId]);
  return (
    <div className="flex min-h-[180px] flex-col gap-3" data-testid="brain-coverage">
      {!state || q.isPending ? (
        <Skeleton lines={4} />
      ) : q.isError ? (
        <ErrorLine
          align="start"
          action={
            <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
              <RotateCw /> Retry
            </Button>
          }
        >
          {q.error instanceof Error ? q.error.message : 'Coverage could not load.'}
        </ErrorLine>
      ) : (
        <Table>
          <TableCaption className="sr-only">Brain coverage by department</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Department</TableHead>
              <TableHead>Brain folder</TableHead>
              <TableHead className="text-end">Files</TableHead>
              <TableHead className="text-end">Changed in 7 days</TableHead>
              <TableHead className="text-end">Agents</TableHead>
              <TableHead className="text-end">Skills</TableHead>
              <TableHead>Skills read</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length ? (
              rows.map((r) => (
                <TableRow key={r.department_id} data-testid="brain-coverage-row" data-dept={r.department_id}>
                  <TableCell>{r.name}</TableCell>
                  <TableCell>
                    <MappingCell
                      deptId={r.department_id}
                      deptName={r.name}
                      mapping={mapping.data}
                      canEdit={canEdit}
                      saving={save.isPending}
                      onSave={(value) => {
                        setError(null);
                        save.mutate({ deptId: r.department_id, value }, { onError: (e) => setError(e instanceof Error ? e.message : 'The mapping could not be saved.') });
                      }}
                    />
                  </TableCell>
                  <TableCell className="text-end tabular-nums" data-depends={OE_SLUG}>
                    {state.state === 'none' ? <Badge variant="outline">Not set up</Badge> : r.mapping === 'none' ? <Badge variant="outline">Not mapped</Badge> : figure(r.files_total)}
                  </TableCell>
                  <TableCell className="text-end tabular-nums" data-depends={OE_SLUG}>
                    {state.state === 'none' || r.mapping === 'none' ? '' : figure(r.files_recent_7d)}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{r.agents.toLocaleString('en-US')}</TableCell>
                  <TableCell className="text-end tabular-nums">{r.skills.toLocaleString('en-US')}</TableCell>
                  <TableCell data-depends={OE_SLUG}>{state.state === 'none' ? <Small>Not set up</Small> : <Reads reads={r.reads} />}</TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={7}>
                  <Small>No departments yet.</Small>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
    </div>
  );
});
