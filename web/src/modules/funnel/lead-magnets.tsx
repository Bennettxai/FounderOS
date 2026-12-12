import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, MoreHorizontal, Plus } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { BarChart } from '@/components/ui/bar-chart';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, type ColumnDef } from '@/components/ui/data-table';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ShareBar } from '@/components/ui/share-bar';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCaption, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { SectionHeader, Small } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { SetupLink } from '@/modules/connections/public';
import { chartsQuery, createMagnet, deleteMagnet, funnelKeys, magnetsQuery, updateMagnet, type LeadMagnet, type LeadMagnetInput } from './api';
import { useFunnelParams } from './frame';
import { DELETE_STATEMENT, INVALID_URL_MESSAGE, MAGNET_STATUS_LABEL, MAGNET_STATUSES, linkLabel, validLiveURL, type FunnelSearch, type MagnetStatus } from './model';
import { FailedState, LoadingBlock, TableStateRow } from './states';

const ALL = '__all';

/** The Captures cell: a Trakyo count, or Not tracked with its reason (and Set up link): never 0. */
function CapturesCell({ m }: { m: LeadMagnet }) {
  const c = m.captures;
  if (c?.state === 'tracked' && typeof c.count === 'number') {
    return (
      <span data-testid="funnel-captures" data-state="tracked" title={`Trakyo leads that landed here in the last ${c.period ?? '30d'}`}>
        {c.count}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5" data-testid="funnel-captures" data-state="not_tracked" data-depends={c?.setup ? 'trakyo' : undefined} title={c?.reason}>
      Not tracked
      {c?.setup ? <SetupLink slug="trakyo" hint={c.reason} /> : null}
    </span>
  );
}

function StatusCell({ m, sample }: { m: LeadMagnet; sample: boolean }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (status: MagnetStatus) => updateMagnet(m.id, { status }),
    onSettled: () => qc.invalidateQueries({ queryKey: funnelKeys.all }),
  });
  return (
    <Select
      value={m.status}
      disabled={sample || save.isPending}
      onValueChange={(v) => save.mutate(v as MagnetStatus)}
      items={MAGNET_STATUSES.map((s) => ({ value: s, label: MAGNET_STATUS_LABEL[s] }))}
    >
      <SelectTrigger size="sm" aria-label={`Status of ${m.name}`} data-testid="funnel-magnet-status">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {MAGNET_STATUSES.map((s) => (
          <SelectItem key={s} value={s}>
            {MAGNET_STATUS_LABEL[s]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RowMenu({ m, sample, onEdit, onDelete }: { m: LeadMagnet; sample: boolean; onEdit: () => void; onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={`Actions for ${m.name}`} data-testid="funnel-magnet-menu" />}>
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onEdit}>Edit</DropdownMenuItem>
        <DropdownMenuItem variant="danger" disabled={sample} disabledReason="Sample data can't be changed" onClick={onDelete}>
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const shortDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'Not live yet');

type Draft = { name: string; offer: string; live_url: string; destination: 'email' | 'booking'; campaign: string; status: MagnetStatus; notes: string };
const emptyDraft: Draft = { name: '', offer: '', live_url: '', destination: 'email', campaign: '', status: 'draft', notes: '' };

/** The register sheet (`?magnet=new|<id>`, §3.8). */
function RegisterSheet({ magnet, rows, sample, onClose }: { magnet: string | undefined; rows: LeadMagnet[]; sample: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const editing = magnet && magnet !== 'new' ? rows.find((r) => r.id === magnet) : undefined;
  const [d, setD] = React.useState<Draft>(() =>
    editing
      ? { name: editing.name, offer: editing.offer, live_url: editing.live_url ?? '', destination: editing.destination, campaign: editing.campaign ?? '', status: editing.status, notes: editing.notes ?? '' }
      : emptyDraft,
  );
  const [error, setError] = React.useState<string | null>(null);
  const urlBad = !validLiveURL(d.live_url);
  const nameBad = d.name.trim().length < 1 || d.name.trim().length > 120;
  const save = useMutation({
    mutationFn: async () => {
      const body: LeadMagnetInput = {
        name: d.name.trim(),
        offer: d.offer.trim(),
        live_url: d.live_url.trim() || null,
        destination: d.destination,
        campaign: d.campaign.trim() || null,
        status: d.status,
        notes: d.notes.trim() || null,
      };
      return editing ? updateMagnet(editing.id, body) : createMagnet(body);
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: funnelKeys.all });
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Saving failed.'),
  });
  const open = !!magnet && (magnet === 'new' || !!editing);
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent size={520} data-testid="funnel-register-sheet">
        <SheetHeader>
          <SheetTitle>{editing ? `Edit ${editing.name}` : 'Register a lead magnet'}</SheetTitle>
          <SheetDescription>FounderOS registers the page; it doesn't build or host it.</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="funnel-register-form"
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (urlBad) {
                setError(INVALID_URL_MESSAGE);
                return;
              }
              save.mutate();
            }}
          >
            <Field invalid={nameBad && d.name !== ''}>
              <FieldLabel required>Name</FieldLabel>
              <Input value={d.name} maxLength={120} onChange={(e) => setD({ ...d, name: e.target.value })} name="name" />
              <FieldError match={nameBad && d.name !== ''}>Give it a name of 1 to 120 characters.</FieldError>
            </Field>
            <Field>
              <FieldLabel required>What they get</FieldLabel>
              <Textarea value={d.offer} onChange={(e) => setD({ ...d, offer: e.target.value })} name="offer" rows={2} />
            </Field>
            <Field invalid={urlBad}>
              <FieldLabel>Live link</FieldLabel>
              <Input value={d.live_url} onChange={(e) => setD({ ...d, live_url: e.target.value })} name="live_url" placeholder="https://" inputMode="url" />
              <FieldDescription>An https link with no username or password in it.</FieldDescription>
              <FieldError match={urlBad}>{INVALID_URL_MESSAGE}</FieldError>
            </Field>
            <Field>
              <FieldLabel>Where leads land</FieldLabel>
              <RadioGroup value={d.destination} onValueChange={(v) => setD({ ...d, destination: v as Draft['destination'] })} orientation="horizontal" aria-label="Where leads land">
                <RadioGroupItem value="email">Email list</RadioGroupItem>
                <RadioGroupItem value="booking">Booking</RadioGroupItem>
              </RadioGroup>
            </Field>
            <Field>
              <FieldLabel>Campaign</FieldLabel>
              <Input value={d.campaign} onChange={(e) => setD({ ...d, campaign: e.target.value })} name="campaign" />
            </Field>
            <Field>
              <FieldLabel>Status</FieldLabel>
              <Select value={d.status} onValueChange={(v) => setD({ ...d, status: v as MagnetStatus })} items={MAGNET_STATUSES.map((s) => ({ value: s, label: MAGNET_STATUS_LABEL[s] }))}>
                <SelectTrigger aria-label="Status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MAGNET_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {MAGNET_STATUS_LABEL[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>Notes</FieldLabel>
              <Textarea value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} name="notes" rows={3} />
            </Field>
            {error ? (
              <ErrorLine live data-testid="funnel-register-error">
                {error}
              </ErrorLine>
            ) : null}
          </form>
        </SheetBody>
        <SheetFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="funnel-register-form" busy={save.isPending} disabled={sample || nameBad || d.offer.trim() === ''} data-testid="funnel-register-save">
            {editing ? 'Save' : 'Register'}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** `/funnel/lead-magnets` (§3.8): real CRUD; it never needs a key. */
export function LeadMagnetsScreen() {
  const { params, set } = useFunnelParams();
  const qc = useQueryClient();
  const list = useQuery(magnetsQuery(undefined, params.sample));
  const charts = useQuery(chartsQuery(params.sample));
  const [deleting, setDeleting] = React.useState<LeadMagnet | null>(null);
  const all = list.data?.items ?? [];
  const rows = params.status ? all.filter((m) => m.status === params.status) : all;
  useScreenContext({ title: 'Lead magnets', summary: `${all.length} registered, ${all.filter((m) => m.status === 'live').length} live.`, selectedIds: params.magnet && params.magnet !== 'new' ? [params.magnet] : [] });
  const columns: ColumnDef<LeadMagnet>[] = [
    { id: 'name', header: 'Name', accessorFn: (m) => m.name },
    { id: 'offer', header: 'What they get', accessorFn: (m) => m.offer },
    {
      id: 'link',
      header: 'Link',
      accessorFn: (m) => m.live_url ?? '',
      cell: ({ row }) =>
        row.original.live_url ? (
          <span className="inline-flex items-center gap-1">
            <a href={row.original.live_url} target="_blank" rel="noreferrer" className="text-g-accent-ink underline-offset-2 hover:underline">
              {linkLabel(row.original.live_url)}
            </a>
            <Button size="icon-sm" variant="ghost" aria-label={`Copy the link of ${row.original.name}`} onClick={() => void navigator.clipboard?.writeText(row.original.live_url ?? '')}>
              <Copy />
            </Button>
          </span>
        ) : (
          'No link yet'
        ),
    },
    { id: 'lands', header: 'Lands', accessorFn: (m) => m.destination, cell: ({ row }) => <Badge variant="outline">{row.original.destination === 'email' ? 'Email list' : 'Booking'}</Badge> },
    { id: 'captures', header: 'Captures', accessorFn: (m) => m.captures?.count ?? -1, cell: ({ row }) => <CapturesCell m={row.original} /> },
    { id: 'status', header: 'Status', accessorFn: (m) => m.status, cell: ({ row }) => <StatusCell m={row.original} sample={params.sample} /> },
    { id: 'live', header: 'Went live', accessorFn: (m) => m.went_live_at ?? '', cell: ({ row }) => shortDate(row.original.went_live_at) },
    {
      id: 'menu',
      header: '',
      enableSorting: false,
      cell: ({ row }) => <RowMenu m={row.original} sample={params.sample} onEdit={() => set({ magnet: row.original.id }, { replace: false })} onDelete={() => setDeleting(row.original)} />,
    },
  ];
  const weeks = (charts.data?.went_live_by_week ?? []).map((w) => ({ week: shortDate(`${w.week_start}T00:00:00Z`), pages: w.count }));
  const lands = charts.data?.lands;
  return (
    <div className="flex flex-col gap-5" data-testid="funnel-lead-magnets">
      {list.isPending ? (
        <LoadingBlock rows={2} />
      ) : list.error ? (
        <FailedState error={list.error} />
      ) : (
        <>
          {/* W11-15: the charts, the status filter and the table stay with nothing registered. */}
          <section className="grid gap-4 lg:grid-cols-2" data-layout="funnel.magnets.charts" data-testid="funnel-magnets-charts">
            <Card className="flex flex-col gap-3 p-4">
              <SectionHeader as="h3" size={22} title="Went live" caption="Pages that went live each week, over the last twelve weeks." />
              <BarChart
                label="Pages gone live per week"
                data={all.length === 0 ? [] : weeks}
                x="week"
                series={[{ key: 'pages', label: 'Pages' }]}
                height={180}
                state={all.length === 0 ? 'empty' : undefined}
                emptyText="Nothing has gone live yet."
              />
            </Card>
            <Card className="flex flex-col gap-3 p-4">
              <SectionHeader as="h3" size={22} title="Where leads land" caption="Live pages by destination." />
              {lands && lands.email + lands.booking > 0 ? (
                <ShareBar
                  label="Where leads land"
                  segments={[
                    { id: 'email', label: 'Email list', value: lands.email },
                    { id: 'booking', label: 'Booking', value: lands.booking },
                  ]}
                />
              ) : (
                <Small>Nothing is live yet.</Small>
              )}
            </Card>
          </section>
          <div className="flex flex-wrap items-center justify-between gap-2" data-layout="funnel.magnets.filters">
            <ToggleGroup size="sm" value={[params.status ?? ALL]} onValueChange={(v) => v[0] && set({ status: v[0] === ALL ? undefined : (v[0] as FunnelSearch['status']) })} aria-label="Status filter">
              <ToggleGroupItem value={ALL}>All</ToggleGroupItem>
              {MAGNET_STATUSES.map((s) => (
                <ToggleGroupItem key={s} value={s}>
                  {MAGNET_STATUS_LABEL[s]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Button size="sm" onClick={() => set({ magnet: 'new' }, { replace: false })} disabled={params.sample} data-testid="funnel-register">
              <Plus /> Register
            </Button>
          </div>
          <Card padding="sm" data-layout="funnel.magnets.table" data-testid="funnel-magnets-table">
            {all.length === 0 ? (
              <Table>
                <TableCaption hidden>Lead magnets</TableCaption>
                <TableHeader>
                  <TableRow>
                    {['Name', 'Offer', 'Link', 'Lands', 'Captures', 'Status', 'Went live'].map((h) => (
                      <TableHead key={h}>{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableStateRow colSpan={7} sentence="No lead magnets registered yet.">
                    <Button size="sm" variant="outline" onClick={() => set({ magnet: 'new' }, { replace: false })} disabled={params.sample} data-testid="funnel-magnets-empty">
                      <Plus /> Register
                    </Button>
                  </TableStateRow>
                </TableBody>
              </Table>
            ) : (
              <DataTable caption="Lead magnets" columns={columns} data={rows} getRowId={(m) => m.id} pageSize={25} emptyText="No lead magnets with this status." />
            )}
          </Card>
        </>
      )}
      <RegisterSheet
        key={`${params.magnet ?? ''}:${all.some((m) => m.id === params.magnet) ? 'found' : ''}`}
        magnet={params.magnet}
        rows={all}
        sample={params.sample}
        onClose={() => set({ magnet: undefined })}
      />
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)} tone="danger">
        <AlertDialogContent data-testid="funnel-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>{DELETE_STATEMENT}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              data-testid="funnel-delete-confirm"
              onAction={async () => {
                if (!deleting) return;
                await deleteMagnet(deleting.id);
                await qc.invalidateQueries({ queryKey: funnelKeys.all });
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
