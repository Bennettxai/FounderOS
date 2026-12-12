import { useMemo, useState } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api } from '@/api/client';
import { getWorkspaceId } from '@/api/workspace';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { DataTable, type ColumnDef } from '@/components/ui/data-table';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { NumberField } from '@/components/ui/number-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Muted } from '@/components/ui/typography';
import { membersQuery } from '@/modules/settings/api';
import { createBudget, deleteBudget, updateBudget, usageKeys, type BudgetStatus } from './api';
import { KIND_LABEL, fmtCents } from './format';
import { ViewStates } from './frame';
import { atLeast, useBudgets, useMyRole, viewState } from './hooks';
import { BudgetRuler } from './overview';

type ScopeKind = 'workspace' | 'module' | 'agent' | 'computer' | 'person' | 'kind';
const SCOPES: { id: ScopeKind; label: string }[] = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'module', label: 'Module' },
  { id: 'agent', label: 'Agent' },
  { id: 'computer', label: 'Computer' },
  { id: 'person', label: 'Person' },
  { id: 'kind', label: 'Kind' },
];
const MODULES: Record<string, string> = { studio: 'Studio', lab: 'Content Lab', funnel: 'Funnel', agents: 'Agents', chat: 'Chat', compute: 'Compute', brain: 'Brain', skills: 'Skills' };

const targetsQuery = (kind: ScopeKind) =>
  queryOptions({
    queryKey: ['usage', 'budget-targets', kind],
    queryFn: async (): Promise<{ id: string; label: string }[]> => {
      const header = { 'X-Workspace-ID': getWorkspaceId() ?? '' };
      if (kind === 'agent') {
        const r = await api.GET('/api/v1/fos/agents', { params: { header } });
        return ((r.data as { items?: { id: string; name: string }[] } | undefined)?.items ?? []).map((a) => ({ id: a.id, label: a.name }));
      }
      if (kind === 'computer') {
        const r = await api.GET('/api/v1/fos/compute/computers', { params: { header, query: { limit: 200 } } });
        return (r.data?.items ?? []).filter((c) => c.kind !== 'own_machine').map((c) => ({ id: c.id, label: c.name }));
      }
      return [];
    },
  });

/** New or edit (§3.3): scope, target, monthly cap, alert level, hard stop. */
function BudgetDialog({ open, editing, onOpenChange }: { open: boolean; editing: BudgetStatus | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<ScopeKind>('workspace');
  const [target, setTarget] = useState<string | null>(null);
  const [cap, setCap] = useState<number | null>(editing ? editing.cap_cents / 100 : 50);
  const [alert, setAlert] = useState<number | null>(editing ? editing.alert_pct : 80);
  const [hard, setHard] = useState(editing ? editing.hard_stop : true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const members = useQuery(membersQuery);
  const remote = useQuery({ ...targetsQuery(kind), enabled: open && !editing && (kind === 'agent' || kind === 'computer') });
  const options =
    kind === 'module'
      ? Object.entries(MODULES).map(([id, label]) => ({ id, label }))
      : kind === 'kind'
        ? Object.entries(KIND_LABEL).map(([id, label]) => ({ id, label }))
        : kind === 'person'
          ? (members.data ?? []).map((m) => ({ id: m.user_id, label: m.name || m.email || m.user_id }))
          : (remote.data ?? []);
  const reset = () => {
    setKind('workspace');
    setTarget(null);
    setErr(null);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent data-testid="budget-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit the ${editing.label.toLowerCase()}` : 'New budget'}</DialogTitle>
          <DialogDescription>A monthly cap in USD, in the workspace's time zone.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-4">
            {editing ? null : (
              <>
                <Field>
                  <FieldLabel>Scope</FieldLabel>
                  <Select
                    value={kind}
                    onValueChange={(v) => {
                      setKind(v as ScopeKind);
                      setTarget(null);
                    }}
                  >
                    <SelectTrigger aria-label="Scope">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SCOPES.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                {kind !== 'workspace' ? (
                  <Field>
                    <FieldLabel>Target</FieldLabel>
                    <Combobox items={options.map((o) => o.id)} value={target} itemToStringLabel={(id: string) => options.find((o) => o.id === id)?.label ?? id} onValueChange={(v) => setTarget(v ? String(v) : null)}>
                      <ComboboxInput placeholder="Pick one" aria-label="Target" />
                      <ComboboxContent>
                        {(id: string) => (
                          <ComboboxItem key={id} value={id}>
                            {options.find((o) => o.id === id)?.label ?? id}
                          </ComboboxItem>
                        )}
                      </ComboboxContent>
                    </Combobox>
                  </Field>
                ) : null}
              </>
            )}
            <Field>
              <FieldLabel>Monthly cap in USD</FieldLabel>
              <NumberField aria-label="Monthly cap in USD" min={1} step={1} value={cap} onValueChange={setCap} />
            </Field>
            <Field>
              <FieldLabel>Alert at (%)</FieldLabel>
              <NumberField aria-label="Alert at percent" min={1} max={99} value={alert} onValueChange={setAlert} />
            </Field>
            <div className="flex flex-col gap-1">
              <Switch checked={hard} onCheckedChange={setHard} data-testid="budget-hard-stop">
                Hard stop
              </Switch>
              <Muted>At the cap, paid actions are refused and running cloud machines in this scope are stopped.</Muted>
            </div>
            {err ? (
              <ErrorLine live data-testid="budget-error">
                {err}
              </ErrorLine>
            ) : null}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={busy || (!editing && kind !== 'workspace' && !target)}
            data-testid="budget-save"
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                const body = { cap_cents: Math.round((cap ?? 0) * 100), alert_pct: alert ?? 80, hard_stop: hard };
                if (editing) await updateBudget(editing.id, body);
                else await createBudget({ scope_kind: kind, scope_id: kind === 'workspace' ? null : target, ...body });
                await qc.invalidateQueries({ queryKey: usageKeys.all });
                reset();
                onOpenChange(false);
              } catch (e) {
                setErr(e instanceof Error ? e.message : 'Saving failed.');
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** /usage/budgets (§3.3): every budget against its cap, admin and up edits. */
export function BudgetsScreen({ sample }: { sample?: boolean }) {
  const qc = useQueryClient();
  const q = useBudgets(sample);
  const role = useMyRole();
  const canEdit = atLeast(role, 'admin') && !sample;
  const [dialog, setDialog] = useState<{ editing: BudgetStatus | null } | null>(null);
  const [removing, setRemoving] = useState<BudgetStatus | null>(null);
  const columns = useMemo<ColumnDef<BudgetStatus, unknown>[]>(
    () => [
      { id: 'label', accessorKey: 'label', header: 'Budget' },
      { id: 'cap', accessorKey: 'cap_cents', header: 'Cap', cell: ({ row }) => fmtCents(row.original.cap_cents) },
      { id: 'used', header: 'Used against cap', enableSorting: false, cell: ({ row }) => <BudgetRuler b={row.original} /> },
      { id: 'held', accessorKey: 'held_cents', header: 'Held', cell: ({ row }) => fmtCents(row.original.held_cents) },
      { id: 'alert', accessorKey: 'alert_pct', header: 'Alert', cell: ({ row }) => `${row.original.alert_pct} %` },
      { id: 'hard', header: 'Hard stop', cell: ({ row }) => (row.original.hard_stop ? <Badge size="xs">Hard stop</Badge> : <Muted>Soft</Muted>) },
      { id: 'last', header: 'Last alert', cell: ({ row }) => (row.original.last_alert_at ? new Date(row.original.last_alert_at).toLocaleDateString() : <Muted>None</Muted>) },
      {
        id: 'cal',
        header: 'Estimates',
        enableSorting: false,
        cell: ({ row }) => {
          const c = row.original.calibration;
          if (!c) return <Muted>Not enough runs yet</Muted>;
          const pct = Math.round(Math.abs(c.ratio - 1) * 100);
          return `Estimates run ${pct}% ${c.ratio >= 1 ? 'high' : 'low'}, from ${c.samples} runs`;
        },
      },
      ...(canEdit
        ? ([
            {
              id: 'act',
              header: () => <span className="sr-only">Actions</span>,
              enableSorting: false,
              cell: ({ row }) => (
                <span className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ editing: row.original })}>
                    Edit
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(row.original)}>
                    Delete
                  </Button>
                </span>
              ),
            },
          ] as ColumnDef<BudgetStatus, unknown>[])
        : []),
    ],
    [canEdit],
  );
  const state = viewState(q);
  const items = q.data ?? [];
  return (
    <div className="flex flex-col gap-4" data-testid="usage-budgets">
      <div className="flex justify-end">
        {canEdit ? (
          <Button onClick={() => setDialog({ editing: null })} data-testid="budget-new" data-fos-write>
            <Plus /> New budget
          </Button>
        ) : null}
      </div>
      <Card>
        {state !== 'ready' ? (
          <ViewStates state={state} error={q.error} onRetry={() => void q.refetch()} />
        ) : items.length === 0 ? (
          <Empty data-testid="budgets-empty">
            <EmptyHeader>
              <EmptyTitle>No budgets yet</EmptyTitle>
              <EmptyDescription>Without one, FounderOS asks before each paid action but never stops one.</EmptyDescription>
            </EmptyHeader>
            {canEdit ? (
              <EmptyContent>
                <Button onClick={() => setDialog({ editing: null })} data-fos-write>
                  <Plus /> New budget
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        ) : (
          <DataTable caption="Monthly budgets" columns={columns} data={items} getRowId={(b) => b.id} />
        )}
      </Card>
      <BudgetDialog key={dialog?.editing?.id ?? 'new'} open={!!dialog} editing={dialog?.editing ?? null} onOpenChange={(o) => !o && setDialog(null)} />
      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the {removing?.label.toLowerCase()}?</AlertDialogTitle>
            <AlertDialogDescription>Paid actions in its scope stop being checked against it. Spend already recorded stays.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              onAction={async () => {
                if (!removing) return;
                await deleteBudget(removing.id);
                await qc.invalidateQueries({ queryKey: usageKeys.all });
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
