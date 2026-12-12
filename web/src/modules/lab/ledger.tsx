import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Bar } from '@/components/ui/bar';
import { Card, CardTitle } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { DotNumber } from '@/components/ui/dot-number';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Muted, P } from '@/components/ui/typography';
import { labKeys, voidPrediction, type LabError, type LedgerView } from './api';
import { useLab } from './frame';
import { LabPage, NumStat, NumText } from './common';
import { LabLink } from './nav';
import { pageFilters, type LabSearch } from './search';
import { notConfigured, NotConfiguredNote } from './sections';

const VERDICT_LABEL: Record<string, string> = { beats: 'Beats your normal', at_chance: 'At chance', worse: 'Worse than your normal', not_enough: 'Not enough yet', baseline: 'The baseline' };
const VERDICT_TONE: Record<string, 'ok' | 'warn' | 'err' | 'neutral'> = { beats: 'ok', at_chance: 'neutral', worse: 'err', not_enough: 'neutral', baseline: 'neutral' };

type Prediction = LedgerView['predictions'][number];
const PREDICTION_COLUMNS: ColumnDef<Prediction, unknown>[] = [
  { accessorKey: 'post', header: 'Post' },
  { accessorKey: 'predictor', header: 'Predictor' },
  { accessorKey: 'said', header: 'Said' },
  { accessorKey: 'happened', header: 'Happened' },
  {
    accessorKey: 'result',
    header: 'Result',
    cell: ({ row }) => (
      <Badge size="xs" tone={row.original.result === 'hit' ? 'ok' : row.original.result === 'miss' ? 'warn' : 'neutral'}>
        {row.original.result}
      </Badge>
    ),
  },
  { id: 'frozen', header: 'Frozen', cell: ({ row }) => row.original.frozen_at.slice(0, 10) },
  { id: 'void', header: '', cell: ({ row }) => <VoidButton id={row.original.id} /> },
];

/** Void a prediction (M03 §5.1, manager and up): a reason is required; the row stays in the log as voided. */
function VoidButton({ id }: { id: string }) {
  const { writesOff } = useLab();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" data-testid="void-prediction" disabled={Boolean(writesOff)} title={writesOff ?? undefined} onClick={() => setOpen(true)}>
        Void
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent data-testid="void-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Void this prediction</AlertDialogTitle>
            <AlertDialogDescription>It stays in the log, marked void, and leaves the grading. Say why.</AlertDialogDescription>
          </AlertDialogHeader>
          <Input aria-label="Reason" data-testid="void-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              data-testid="void-confirm"
              disabled={busy || reason.trim().length < 3}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await voidPrediction(id, reason.trim());
                  void qc.invalidateQueries({ queryKey: labKeys.all });
                  setOpen(false);
                } catch (e) {
                  setError((e as LabError).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Void
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Region({ v, id, layout, testid, title, className, children }: { v: LedgerView; id: string; layout: string; testid: string; title: React.ReactNode; className?: string; children: React.ReactNode }) {
  const slug = notConfigured(v, id);
  return (
    <Card data-layout={layout} data-testid={testid} className={['flex min-w-0 flex-col gap-3', className].filter(Boolean).join(' ')}>
      <CardTitle>{title}</CardTitle>
      {slug ? <NotConfiguredNote slug={slug} /> : <div data-depends="apify" className="flex min-w-0 flex-col gap-3">{children}</div>}
    </Card>
  );
}

/** Ledger (W10-19, §5.4.5): calibration | reliability; predictors; predictions; tests | the Lab's own forecasts. */
function Ledger({ v }: { v: LedgerView }) {
  return (
    <div className="lab-body" data-testid="lab-ledger">
      <div className="lab-two">
        <Region v={v} id="calibration" layout="lab-ledger.calibration" testid="calibration-card" title="Calibration">
          <DotNumber value={v.calibration_figure} label={v.calibration} />
          <P data-testid="calibration" className="text-g-ink">
            {v.calibration}
          </P>
          {v.calibration_note ? <Muted data-testid="calibration-note">{v.calibration_note}</Muted> : null}
        </Region>
        <Region v={v} id="reliability" layout="lab-ledger.reliability" testid="reliability" title="Reliability by band">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Your pick said</TableHead>
                <TableHead>Picks</TableHead>
                <TableHead>Landed there</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {v.reliability.map((r) => (
                <TableRow key={r.band}>
                  <TableCell>{r.band}</TableCell>
                  <TableCell>
                    <NumText num={r.predicted} />
                  </TableCell>
                  <TableCell>
                    <div className="flex min-w-32 items-center gap-2">
                      <Bar className="flex-1" size="sm" showLabel={false} label={`${r.band}: landed there`} value={r.landed.value} max={1} />
                      <NumText num={r.landed} />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Region>
      </div>
      <Region v={v} id="predictors" layout="lab-ledger.predictors" testid="predictors" title="Predictors">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Predictor</TableHead>
              <TableHead>Verdict</TableHead>
              <TableHead>Pairwise</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {v.predictors
              .filter((p) => !p.hidden)
              .map((p) => (
                <TableRow key={p.id} data-testid="predictor-row">
                  <TableCell>
                    {p.label}
                    {p.never_hidden ? <Muted>The baseline, not a forecast</Muted> : null}
                  </TableCell>
                  <TableCell>
                    <Badge size="xs" tone={VERDICT_TONE[p.verdict] ?? 'neutral'}>
                      {VERDICT_LABEL[p.verdict] ?? p.verdict}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Tooltip>
                      <TooltipTrigger render={<span data-testid="predictor-text" />}>{p.text}</TooltipTrigger>
                      <TooltipContent>Within-creator pairwise accuracy at 7 days.</TooltipContent>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
        {v.predictors
          .filter((p) => p.hidden)
          .map((p) => (
            <Muted key={p.id} data-testid="hidden-predictor">
              {p.reason}
            </Muted>
          ))}
      </Region>
      <Region v={v} id="predictions" layout="lab-ledger.predictions" testid="predictions" title="Predictions">
        <DataTable caption="Frozen predictions and what happened" columns={PREDICTION_COLUMNS} data={v.predictions} getRowId={(r) => r.id} pageSize={10} emptyText="No frozen predictions yet. Freeze your pick on a script before it posts." />
      </Region>
      <div className="lab-two">
        <Region v={v} id="tests" layout="lab-ledger.tests" testid="tests" title="Tests">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Hypothesis</TableHead>
                <TableHead>Arms</TableHead>
                <TableHead>State</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {v.tests.map((t) => (
                <TableRow key={t.id}>
                  <TableCell>
                    <LabLink patch={{ test: t.id }}>{t.hypothesis}</LabLink>
                  </TableCell>
                  <TableCell>{t.arms}</TableCell>
                  <TableCell>
                    <Badge size="xs">{t.verdict}</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {v.tests.length === 0 ? <Muted>No tests logged yet.</Muted> : null}
        </Region>
        <Region v={v} id="forecasts" layout="lab-ledger.forecasts" testid="forecasts" title="The Lab's own forecasts">
          <div className="grid grid-cols-2 gap-3">
            {v.forecasts.map((f) => (
              <div key={f.kind + f.label} className="flex flex-col gap-1">
                <NumStat label={`${f.label}: said`} num={f.said} source="Content Lab forecast" />
                <NumStat label={`${f.label}: actual`} num={f.actual} source="FounderOS usage ledger" />
              </div>
            ))}
          </div>
          {v.forecasts.length === 0 ? <Muted>No forecast has been graded yet.</Muted> : null}
        </Region>
      </div>
    </div>
  );
}

function LedgerSkeleton() {
  return (
    <div className="lab-body">
      <div className="lab-two">
        <Skeleton shape="card" className="h-52" />
        <Skeleton shape="card" className="h-52" />
      </div>
      <Skeleton shape="card" className="h-64" />
    </div>
  );
}

export function LedgerScreen({ search }: { search: LabSearch }) {
  return (
    <LabPage name="ledger" filters={pageFilters(search, [])} title="Content Lab: Ledger" skeleton={<LedgerSkeleton />}>
      {(v) => <Ledger v={v} />}
    </LabPage>
  );
}
