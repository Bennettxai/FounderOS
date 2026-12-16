import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { type ColumnDef } from '@tanstack/react-table';
import { Megaphone, MessageSquare, Play, Plus, Users } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AgentAvatar } from '@/avatars';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { Confirmation } from '@/components/ui/confirmation';
import { DataTable, DataTableColumnHeader } from '@/components/ui/data-table';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { SearchInput } from '@/components/ui/input-group';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { Stat } from '@/components/ui/stat';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Muted, Small } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import { TeamMap } from '@/modules/home/team-map';
import {
  approve,
  reject,
  threadContextQuery,
  activityQuery,
  agentsQuery,
  broadcastsQuery,
  deliverablesQuery,
  departmentsQuery,
  membersQuery,
  peopleQuery,
  runTask,
  schedulesQuery,
  seatPerson,
  statsQuery,
  tasksQuery,
  unseatPerson,
  updateSchedule,
  updateTask,
  type AgentSummary,
  type Deliverable,
  type Schedule,
  type Task,
} from './api';
import { AgentFormDialog, BroadcastDialog, ScheduleDialog, TaskDialog, useRefresh } from './dialogs';
import { useAvatarAgents, useMessageAgent } from './avatar-edit';
import { STATUS_LABEL, TIER_LABEL, ago, groupByDepartment, overdue, sortTasks, statusTone, when, type AgentStatus } from './model';
import { atLeast, reasonFor, useRole } from './role';
import { useScreenContext } from './screen-context';
import { useOpenAgentSheet } from './sheet';
import { modelLabel } from './thread-view';

/**
 * /agents (M05 §3.4, U05 and U07): the stat tiles, then the tabs Roster,
 * Review (n), Tasks, Schedules and Activity (?tab=). The roster groups agents
 * by department, then Support; people are seated per department. Built-in
 * agents are listed in Support on a fresh install; nothing else is seeded.
 */
export const ROSTER_TABS = ['roster', 'map', 'review', 'tasks', 'schedules', 'activity'] as const;
export type RosterTab = (typeof ROSTER_TABS)[number];
export type RosterSearch = { tab?: RosterTab; dept?: string; status?: AgentStatus; q?: string };

const STATUS_FILTERS: AgentStatus[] = ['running', 'idle', 'needs_setup', 'error', 'paused', 'archived'];

export function RosterScreen({ search, onSearch }: { search: RosterSearch; onSearch: (s: RosterSearch) => void }) {
  const { role } = useRole();
  const [adding, setAdding] = React.useState(false);
  const [broadcasting, setBroadcasting] = React.useState(false);
  const pending = useQuery(deliverablesQuery('pending'));
  const tab = search.tab ?? 'roster';
  const manager = atLeast(role, 'manager');
  return (
    <Page data-module="agents">
      <PageHeader
        data-region="agents.header"
        title="Agents"
        caption="Your workforce: who does what, what needs your review, and what runs on its own."
        actions={
          <>
            <Button variant="outline" onClick={() => setBroadcasting(true)} disabled={!manager} disabledReason={manager ? undefined : reasonFor('manager')} data-testid="broadcast-open">
              <Megaphone /> Broadcast
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)} disabled={!manager} disabledReason={manager ? undefined : reasonFor('manager')} data-testid="add-agent" data-fos-write>
              <Plus /> Add agent
            </Button>
          </>
        }
      />
      <PageBody>
        <ModelBanner />
        <StatTiles />
        <Tabs value={tab} onValueChange={(v) => onSearch({ ...search, tab: v as RosterTab })} variant="line">
          <TabsList aria-label="Agents" data-region="agents.tabs" overflow="scroll">
            <TabsTrigger value="roster">Roster</TabsTrigger>
            <TabsTrigger value="map">Map</TabsTrigger>
            <TabsTrigger value="review" data-testid="tab-review">
              Review{pending.data && pending.data.length ? ` (${pending.data.length})` : ''}
            </TabsTrigger>
            <TabsTrigger value="tasks">Tasks</TabsTrigger>
            <TabsTrigger value="schedules">Schedules</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
          </TabsList>
          <TabsContent value="roster" data-region="agents.roster">
            <RosterTab search={search} onSearch={onSearch} onAdd={() => setAdding(true)} canAdd={manager} />
          </TabsContent>
          <TabsContent value="map">
            <Card><TeamMap /></Card>
          </TabsContent>
          <TabsContent value="review">
            <ReviewTab />
          </TabsContent>
          <TabsContent value="tasks">
            <TasksTab canAgentTasks={manager} />
          </TabsContent>
          <TabsContent value="schedules">
            <SchedulesTab canEdit={manager} />
          </TabsContent>
          <TabsContent value="activity">
            <ActivityTab />
          </TabsContent>
        </Tabs>
      </PageBody>
      {adding ? <AgentFormDialog open={adding} onOpenChange={setAdding} /> : null}
      {broadcasting ? <BroadcastDialog open={broadcasting} onOpenChange={setBroadcasting} /> : null}
    </Page>
  );
}

/** With no model provider no agent can run (honesty): say so, with Set up. */
function ModelBanner() {
  const ctx = useQuery(threadContextQuery);
  if (!ctx.data || modelLabel(ctx.data).configured) return null;
  return (
    <Alert data-testid="agents-not-configured" data-depends="llm">
      <AlertTitle className="flex items-center gap-2">
        <Badge variant="outline">Not set up</Badge> Agents can't run yet
      </AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        Agent runs, chats and schedules need a model key.
        <SetupLink slug="llm" />
      </AlertDescription>
    </Alert>
  );
}

function StatTiles() {
  const q = useQuery(statsQuery);
  const s = q.data;
  const state = q.isPending ? 'loading' : q.error ? 'error' : 'ready';
  const tile = (label: string, v: number | null | undefined, source: string) => (
    <Stat label={label} value={s ? (v ?? null) : null} source={source} state={state} variant="card" missing={s && v === null ? 'Not reported' : undefined} />
  );
  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-5" data-testid="agent-stats" data-region="agents.stats">
      {tile('Total', s?.total, 'agents, not archived')}
      {tile('Active', s?.active, 'agents running work')}
      {tile('Open tasks', s?.open_tasks, 'tasks not done')}
      {tile('Schedules', s?.schedules, 'enabled schedules')}
      {tile('Runs 7d', s?.runs_7d, 'runs in the last 7 days')}
    </div>
  );
}

// ---- Roster ----

function RosterTab({ search, onSearch, onAdd, canAdd }: { search: RosterSearch; onSearch: (s: RosterSearch) => void; onAdd: () => void; canAdd: boolean }) {
  const agents = useQuery(agentsQuery);
  const departments = useQuery(departmentsQuery);
  const pending = useQuery(deliverablesQuery('pending'));
  const open = useOpenAgentSheet();
  const { message, busy } = useMessageAgent();
  const dept = departments.data?.find((d) => d.slug === search.dept) ?? null;
  const q = (search.q ?? '').toLowerCase();
  const all = agents.data ?? [];
  const visible = all.filter(
    (a) =>
      (!dept || a.department_id === dept.id) &&
      (!search.status || a.status === search.status) &&
      (!q || a.name.toLowerCase().includes(q) || a.role.toLowerCase().includes(q) || a.slug.includes(q)),
  );
  const counts = STATUS_FILTERS.map((s) => [s, all.filter((a) => a.status === s).length] as const).filter(([, n]) => n > 0);
  useScreenContext({
    title: 'Agents',
    selectedIds: dept ? [dept.id] : [],
    summary: [
      `Agents by status: ${counts.map(([s, n]) => `${STATUS_LABEL[s]} ${n}`).join(', ') || 'none'}.`,
      `Pending deliverables: ${pending.data ? pending.data.length : 'unknown'}.`,
      ...visible.slice(0, 40).map((a) => `- ${a.name} (${a.role || 'no role'}): ${STATUS_LABEL[a.status]}${a.last_run_at ? `, last run ${ago(a.last_run_at)}` : ''}`),
    ].join('\n'),
    quickActions: [
      { label: 'Who is idle?', prompt: 'Which agents are idle right now?' },
      { label: 'What needs my review?', prompt: 'What deliverables need my review?' },
    ],
  });
  if (agents.isPending) return <Skeleton lines={4} data-testid="roster-loading" />;
  if (agents.error)
    return (
      <ErrorLine
        action={
          <Button size="sm" variant="ghost" onClick={() => void agents.refetch()}>
            Retry
          </Button>
        }
      >
        {agents.error.message}
      </ErrorLine>
    );
  const groups = groupByDepartment(visible, departments.data ?? []);
  const onlyBuiltins = all.every((a) => a.builtin);
  return (
    <div className="flex flex-col gap-4" data-testid="roster">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput className="w-full max-w-60" value={search.q ?? ''} onValueChange={(v) => onSearch({ ...search, q: v || undefined })} placeholder="Search agents" aria-label="Search agents" />
        {(departments.data ?? []).map((d) => (
          <Chip key={d.id} size="compact" pressed={search.dept === d.slug} onPressedChange={(on) => onSearch({ ...search, dept: on ? d.slug : undefined })} data-testid="dept-chip">
            {d.name}
          </Chip>
        ))}
        {counts.map(([s, n]) => (
          <Chip key={s} size="compact" count={n} pressed={search.status === s} onPressedChange={(on) => onSearch({ ...search, status: on ? s : undefined })} data-testid="status-chip">
            {STATUS_LABEL[s]}
          </Chip>
        ))}
      </div>
      {onlyBuiltins && !search.q && !search.status && !search.dept ? (
        <Empty data-testid="roster-empty">
          <EmptyHeader>
            <EmptyMedia>
              <Users />
            </EmptyMedia>
            <EmptyTitle>No agents yet. Add your first agent.</EmptyTitle>
            <EmptyDescription>The built-in agents below are always here; they route and help but aren't your team.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="primary" onClick={onAdd} disabled={!canAdd} disabledReason={canAdd ? undefined : reasonFor('manager')}>
              <Plus /> Add agent
            </Button>
          </EmptyContent>
        </Empty>
      ) : null}
      {groups.length === 0 ? <Muted>No agent matches these filters.</Muted> : null}
      {groups.map((g) => (
        <section key={g.id ?? 'support'} className="flex flex-col gap-2" data-testid="roster-group" data-group={g.name}>
          <div className="flex items-center gap-2">
            <Small>{g.name}</Small>
            <Badge size="xs" variant="outline">
              {g.agents.length}
            </Badge>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {g.agents.map((a) => (
              <AgentCard key={a.id} a={a} onOpen={() => open(a.id)} onMessage={() => void message(a.id)} busy={busy === a.id} />
            ))}
          </div>
          {g.id ? <People departmentId={g.id} /> : null}
        </section>
      ))}
    </div>
  );
}

function AgentCard({ a, onOpen, onMessage, busy }: { a: AgentSummary; onOpen: () => void; onMessage: () => void; busy: boolean }) {
  // The card opens the sheet on a click anywhere; keyboard users get the name
  // button, so the Message button is never nested inside another control.
  return (
    <Card interactive padding="sm" onClick={onOpen} data-testid="agent-card" data-agent={a.id} data-status={a.status}>
      <div className="flex items-start gap-3">
        <AgentAvatar agent={a} size="md" derive={{ status: a.status }} showStatus decorative />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <button
            type="button"
            className="truncate rounded-[4px] text-start text-[13.5px] font-medium text-g-ink outline-none focus-visible:glass-focus"
            aria-label={`Open ${a.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
          >
            {a.name}
          </button>
          <span className="truncate text-cap text-g-muted">{a.role || 'No role yet'}</span>
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge size="xs" tone={statusTone(a.status)}>
              {STATUS_LABEL[a.status]}
            </Badge>
            <Badge size="xs" variant="outline">
              {TIER_LABEL[a.tier] ?? a.tier}
            </Badge>
            {a.builtin ? (
              <Badge size="xs" variant="outline">
                Built in
              </Badge>
            ) : null}
            {a.computer_id ? (
              <Badge size="xs" variant="outline">
                Has a computer
              </Badge>
            ) : null}
          </span>
          <span className="text-faint text-g-muted">{a.last_run_at ? `Last run ${ago(a.last_run_at)}${a.last_run_ok === false ? ', failed' : ''}` : 'Never run'}</span>
        </div>
        {a.status !== 'archived' ? (
          <Button
            size="sm"
            variant="outline"
            busy={busy}
            aria-label={`Message ${a.name}`}
            data-testid="agent-message"
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onMessage();
            }}
          >
            <MessageSquare /> Message
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function People({ departmentId }: { departmentId: string }) {
  const { role } = useRole();
  const refresh = useRefresh();
  const people = useQuery(peopleQuery);
  const members = useQuery(membersQuery);
  const seated = (people.data ?? []).filter((p) => p.department_id === departmentId);
  const manager = atLeast(role, 'manager');
  const free = (members.data ?? []).filter((m) => !seated.some((p) => p.user_id === m.user_id));
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="people">
      <Muted>People:</Muted>
      {seated.length === 0 ? <Muted>nobody seated</Muted> : null}
      {seated.map((p) => (
        <Chip key={p.id} size="compact" onRemove={manager ? () => void unseatPerson(p.id).then(refresh) : undefined} removeLabel={`Remove ${p.name ?? p.email ?? 'them'}`}>
          {p.name ?? p.email ?? 'A member'}
          {p.title ? ` · ${p.title}` : ''}
        </Chip>
      ))}
      {manager && free.length ? (
        <Combobox
          items={free.map((m) => m.user_id)}
          itemToStringLabel={(id: string) => free.find((m) => m.user_id === id)?.name ?? id}
          onValueChange={(v) =>
            v
              ? void seatPerson({ department_id: departmentId, user_id: String(v) })
                  .then(refresh)
                  .catch((e) => toast.error("They weren't seated", { description: e instanceof Error ? e.message : String(e) }))
              : undefined
          }
        >
          <ComboboxInput size="sm" placeholder="Seat a person" aria-label="Seat a person" className="w-48" />
          <ComboboxContent>
            {(id: string) => (
              <ComboboxItem key={id} value={id}>
                {free.find((m) => m.user_id === id)?.name ?? id}
              </ComboboxItem>
            )}
          </ComboboxContent>
        </Combobox>
      ) : null}
    </div>
  );
}

// ---- Review ----

function ReviewTab() {
  const q = useQuery(deliverablesQuery('pending'));
  const refresh = useRefresh();
  const open = useOpenAgentSheet();
  const [rejecting, setRejecting] = React.useState<Deliverable | null>(null);
  const look = useAvatarAgents();
  if (q.isPending) return <Skeleton lines={3} />;
  if (q.error) return <ErrorLine>{q.error.message}</ErrorLine>;
  if (!q.data.length)
    return (
      <Empty inline data-testid="review-empty">
        <EmptyHeader>
          <EmptyTitle>Nothing to review.</EmptyTitle>
          <EmptyDescription>Work from tasks, schedules and dispatches lands here when it's done.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div className="flex flex-col gap-3" data-testid="review">
      {q.data.map((d) => (
        <div key={d.id} data-testid="deliverable" data-id={d.id} className="flex flex-col gap-1">
          <Confirmation
            title={
              <span className="inline-flex items-center gap-2" data-agent-id={d.agent.id}>
                <AgentAvatar agent={look(d.agent)} size="xs" decorative />
                {`${d.agent.name}: ${d.title}`}
              </span>
            }
            description={
              <span className="flex flex-col gap-1">
                <span>{d.summary}</span>
                <span className="text-faint">{ago(d.created_at)}</span>
              </span>
            }
            cost={null}
            status="pending"
            approveLabel="Approve"
            denyLabel="Reject"
            onApprove={async () => {
              if (!d.approval_id) return;
              await approve(d.approval_id);
              toast.success('Approved');
              refresh();
            }}
            onDeny={() => setRejecting(d)}
          />
          <span className="flex gap-2">
            <Button size="sm" variant="link" onClick={() => open(d.agent.id, 'runs')}>
              Open the run
            </Button>
          </span>
        </div>
      ))}
      <RejectDeliverable key={rejecting?.id ?? 'none'} d={rejecting} onClose={() => setRejecting(null)} onDone={refresh} />
    </div>
  );
}

/** Reject needs a reason (§6.7): Reject stays off until one is typed. */
function RejectDeliverable({ d, onClose, onDone }: { d: Deliverable | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <Dialog open={!!d} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent size="sm" data-testid="reject-deliverable">
        <DialogHeader>
          <DialogTitle>Reject this work</DialogTitle>
          <DialogDescription>{d?.title}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel required>Why are you rejecting it?</FieldLabel>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} autosize placeholder="The agent reads this." aria-label="Reason" />
          </Field>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            busy={busy}
            disabled={!reason.trim()}
            disabledReason={reason.trim() ? undefined : 'Say why first'}
            data-testid="reject-submit"
            onClick={() => {
              if (!d?.approval_id) return;
              setBusy(true);
              setError(null);
              reject(d.approval_id, reason.trim())
                .then(() => {
                  toast.success('Rejected');
                  onDone();
                  onClose();
                })
                .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                .finally(() => setBusy(false));
            }}
          >
            Reject
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- Tasks ----

function TasksTab({ canAgentTasks }: { canAgentTasks: boolean }) {
  const q = useQuery(tasksQuery(null));
  const refresh = useRefresh();
  const [adding, setAdding] = React.useState(false);
  const [editing, setEditing] = React.useState<Task | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const tasks = React.useMemo(() => sortTasks(q.data ?? []), [q.data]);
  const openCount = tasks.filter((t) => t.status !== 'done');
  useScreenContext({
    title: 'Agent tasks',
    summary: `Open tasks: ${openCount.length}. Overdue: ${openCount.filter((t) => overdue(t)).length}.\n${openCount
      .slice(0, 40)
      .map((t) => `- ${t.title} (${t.agent?.name ?? 'Me'}, ${t.status}${t.due_at ? `, due ${t.due_at.slice(0, 10)}` : ''})`)
      .join('\n')}`,
    quickActions: [{ label: 'What is overdue?', prompt: 'Which tasks are overdue?' }],
  });
  const run = async (t: Task) => {
    setError(null);
    try {
      const r = await runTask(t.id);
      toast.success(r.receipt.text);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const columns: ColumnDef<Task, unknown>[] = [
    { accessorKey: 'title', header: ({ column }) => <DataTableColumnHeader column={column} title="Title" />, cell: ({ row }) => <span className="font-medium">{row.original.title}</span> },
    { id: 'owner', accessorFn: (t) => t.agent?.name ?? 'Me', header: 'For' },
    {
      accessorKey: 'status',
      header: 'Status',
      cell: ({ row }) => (
        <Badge size="xs" tone={row.original.status === 'done' ? 'ok' : row.original.status === 'blocked' ? 'err' : row.original.status === 'doing' ? 'accent' : 'neutral'}>
          {row.original.status}
        </Badge>
      ),
    },
    { accessorKey: 'priority', header: 'Priority' },
    { id: 'horizon', accessorFn: (t) => t.horizon ?? '', header: 'Horizon' },
    {
      id: 'due',
      accessorFn: (t) => t.due_at ?? '',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Due" />,
      cell: ({ row }) => (row.original.due_at ? <span className={overdue(row.original) ? 'text-g-err' : undefined}>{when(row.original.due_at)}</span> : null),
    },
    { id: 'last', accessorFn: (t) => t.last_run?.status ?? '', header: 'Last run', cell: ({ row }) => (row.original.last_run ? `${row.original.last_run.status} ${ago(row.original.last_run.finished_at ?? row.original.last_run.started_at) ?? ''}` : null) },
    {
      id: 'actions',
      header: '',
      enableSorting: false,
      cell: ({ row }) => (
        <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          {row.original.owner_kind === 'agent' && row.original.status !== 'done' ? (
            <Button size="sm" variant="ghost" onClick={() => void run(row.original)} data-testid="task-run">
              <Play /> Run now
            </Button>
          ) : null}
          {row.original.status !== 'done' ? (
            <Button size="sm" variant="ghost" onClick={() => void updateTask(row.original.id, { status: 'done' }).then(refresh).catch((e) => setError(e instanceof Error ? e.message : String(e)))}>
              Done
            </Button>
          ) : null}
        </span>
      ),
    },
  ];
  if (q.isPending) return <Skeleton lines={4} />;
  if (q.error) return <ErrorLine>{q.error.message}</ErrorLine>;
  return (
    <div className="flex flex-col gap-3" data-testid="tasks">
      <DataTable
        columns={columns}
        data={tasks}
        caption="Tasks"
        searchColumn="title"
        searchPlaceholder="Search tasks"
        filters={[
          { column: 'status', title: 'Status', options: ['open', 'doing', 'blocked', 'done'].map((s) => ({ value: s, label: s })) },
          { column: 'owner', title: 'For', options: Array.from(new Set(tasks.map((t) => t.agent?.name ?? 'Me'))).map((n) => ({ value: n, label: n })) },
        ]}
        getRowId={(t) => t.id}
        onRowClick={(t) => setEditing(t)}
        emptyText="No tasks yet."
        toolbarEnd={
          <Button size="sm" variant="primary" onClick={() => setAdding(true)} data-testid="add-task">
            <Plus /> Add task
          </Button>
        }
      />
      {!canAgentTasks ? <Muted>You can add your own tasks; managers give agents theirs.</Muted> : null}
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      {adding ? <TaskDialog open={adding} onOpenChange={setAdding} /> : null}
      {editing ? <TaskDialog key={editing.id} open={!!editing} onOpenChange={(o) => (!o ? setEditing(null) : undefined)} task={editing} /> : null}
    </div>
  );
}

// ---- Schedules ----

function SchedulesTab({ canEdit }: { canEdit: boolean }) {
  const q = useQuery(schedulesQuery(null));
  const refresh = useRefresh();
  const open = useOpenAgentSheet();
  const [adding, setAdding] = React.useState(false);
  const columns: ColumnDef<Schedule, unknown>[] = [
    { id: 'agent', accessorFn: (s) => s.agent?.name ?? '', header: 'Agent', cell: ({ row }) => <Button size="sm" variant="link" onClick={() => open(row.original.agent_id, 'work')}>{row.original.agent?.name}</Button> },
    { id: 'what', accessorFn: (s) => s.prompt, header: 'Prompt or task', cell: ({ row }) => <span className="line-clamp-2">{row.original.prompt || 'Runs its task'}</span> },
    {
      id: 'when',
      accessorFn: (s) => s.cron,
      header: 'When',
      cell: ({ row }) => (
        <span className="flex flex-col">
          <span data-testid="schedule-cron-text">{row.original.cron_text}</span>
          <span className="font-mono text-faint text-g-muted">{row.original.cron}</span>
        </span>
      ),
    },
    { id: 'next', accessorFn: (s) => s.next_runs[0] ?? '', header: 'Next', cell: ({ row }) => (row.original.next_runs[0] ? when(row.original.next_runs[0]) : null) },
    { id: 'last', accessorFn: (s) => s.last_run_at ?? '', header: 'Last run', cell: ({ row }) => ago(row.original.last_run_at) },
    {
      id: 'enabled',
      accessorFn: (s) => s.enabled,
      header: 'On',
      enableSorting: false,
      cell: ({ row }) => (
        <Switch
          aria-label={`Schedule for ${row.original.agent?.name ?? 'agent'} on`}
          checked={row.original.enabled}
          disabled={!canEdit}
          disabledReason={canEdit ? undefined : reasonFor('manager')}
          onCheckedChange={(on) => void updateSchedule(row.original.id, { enabled: on }).then(refresh)}
        />
      ),
    },
  ];
  if (q.isPending) return <Skeleton lines={4} />;
  if (q.error) return <ErrorLine>{q.error.message}</ErrorLine>;
  return (
    <div className="flex flex-col gap-3" data-testid="schedules">
      {q.data.worker === 'paused' && q.data.items.some((s) => s.enabled) ? (
        <Alert tone="warn" data-testid="schedules-paused">
          <AlertTitle>Schedules are paused: the job worker is not running</AlertTitle>
          <AlertDescription>Nothing runs on a schedule until the BusinessOS job worker is back.</AlertDescription>
        </Alert>
      ) : null}
      <DataTable
        columns={columns}
        data={q.data.items}
        caption="Schedules"
        getRowId={(s) => s.id}
        emptyText="No schedules yet."
        toolbarEnd={
          <Button size="sm" variant="primary" onClick={() => setAdding(true)} disabled={!canEdit} disabledReason={canEdit ? undefined : reasonFor('manager')} data-testid="add-schedule">
            <Plus /> Add schedule
          </Button>
        }
      />
      {adding ? <ScheduleDialog open={adding} onOpenChange={setAdding} /> : null}
    </div>
  );
}

// ---- Activity ----

const KIND_LABEL: Record<string, string> = { run: 'Run', message: 'Reply', broadcast: 'Broadcast reply', decision: 'Decision' };

function ActivityTab() {
  const q = useQuery(activityQuery(null, 100));
  const agents = useQuery(agentsQuery);
  const broadcasts = useQuery(broadcastsQuery);
  const open = useOpenAgentSheet();
  const name = (id: string | null) => agents.data?.find((a) => a.id === id)?.name ?? 'An agent';
  const look = useAvatarAgents();
  return (
    <div className="flex flex-col gap-4" data-testid="activity">
      {q.isPending ? (
        <Skeleton lines={4} />
      ) : q.error ? (
        <ErrorLine>{q.error.message}</ErrorLine>
      ) : q.data.length === 0 ? (
        <Muted data-testid="activity-empty">Nothing has happened yet.</Muted>
      ) : (
        <ItemGroup divided>
          {q.data.map((it) => (
            <Item key={`${it.kind}-${it.id}`} size="sm" interactive={!!it.agent_id} onClick={it.agent_id ? () => open(it.agent_id!, 'runs') : undefined} data-testid="activity-item" data-kind={it.kind}>
              <ItemContent>
                <ItemTitle className="flex items-center gap-2">
                  <Badge size="xs" tone={it.ok === true ? 'ok' : it.ok === false ? 'err' : 'neutral'}>
                    {KIND_LABEL[it.kind] ?? it.kind}
                  </Badge>
                  {it.agent_id ? (
                    <span className="inline-flex items-center gap-1.5" data-agent-id={it.agent_id}>
                      <AgentAvatar agent={look({ id: it.agent_id, name: name(it.agent_id) })} size="xs" decorative />
                      {name(it.agent_id)}
                    </span>
                  ) : (
                    name(it.agent_id)
                  )}
                </ItemTitle>
                <ItemDescription className="line-clamp-2">{it.summary}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-faint text-g-muted">{ago(it.at)}</span>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      )}
      <section className="flex flex-col gap-2" data-testid="broadcasts">
        <Small>Last broadcasts</Small>
        {broadcasts.data && broadcasts.data.length ? (
          <ItemGroup divided>
            {broadcasts.data.map((b) => (
              <Item key={b.id} size="sm">
                <ItemContent>
                  <ItemTitle className="line-clamp-1">{b.content}</ItemTitle>
                  <ItemDescription>
                    {b.reply_count} of {b.agent_count} answered · {ago(b.created_at)}
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        ) : (
          <Muted>No broadcasts yet.</Muted>
        )}
      </section>
    </div>
  );
}

