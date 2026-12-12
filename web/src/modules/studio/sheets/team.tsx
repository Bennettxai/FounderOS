import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { AgentAvatar } from '@/avatars';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { SheetBody, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { agentsQuery } from '@/modules/agents/api';
import { approveEdit, handoff, studioKeys, teamQuery, type TeamView } from '../api';
import { BeginEditDialog } from '../begin-edit';
import { age } from '../model';
import { MemberPublishDialog } from '../post';
import { StudioErrorLine, atLeast, messageOf, useStudioRole } from '../states';

type Row = TeamView['rows'][number];
const STATES = [
  { id: 'passed', label: 'Passed' },
  { id: 'editing', label: 'Editing' },
  { id: 'with_reviewer', label: 'With reviewer' },
  { id: 'ready_to_post', label: 'Ready to post' },
  { id: 'posted', label: 'Posted' },
] as const;
const STATE_LABEL: Record<string, string> = Object.fromEntries(STATES.map((s) => [s.id, s.label]));

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

/** The handoff actions per state (§6.10); each runs directly. */
function RowActions({ row, manager, onBegin, onPublish, onSendBack }: { row: Row; manager: boolean; onBegin: (shootId: string) => void; onPublish: (editId: string) => void; onSendBack: (editId: string) => void }) {
  const qc = useQueryClient();
  const go = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast({ title: done, tone: 'ok' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  const id = row.edit_id;
  return (
    <span className="flex flex-wrap gap-1">
      {row.state === 'passed' && row.shoot_id ? (
        <Button size="sm" variant="ghost" onClick={() => onBegin(row.shoot_id!)}>
          Begin edit
        </Button>
      ) : null}
      {id && row.state === 'editing' && !manager ? (
        <Button size="sm" variant="ghost" onClick={() => void go(() => handoff(id, { action: 'send_for_approval' }), 'Sent for approval')} data-testid="send-for-approval">
          Send for approval
        </Button>
      ) : null}
      {id && row.state === 'editing' && !manager ? (
        <Button size="sm" variant="ghost" onClick={() => void go(() => handoff(id, { action: 'release' }), 'Released')}>
          Release
        </Button>
      ) : null}
      {id && row.state === 'with_reviewer' && manager ? (
        <>
          <Button size="sm" variant="ghost" onClick={() => void go(() => approveEdit(id, row.version ?? 1), 'Approved')} data-testid="team-approve">
            Approve
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onSendBack(id)} data-testid="send-back">
            Send back
          </Button>
        </>
      ) : null}
      {id && manager && (row.state === 'editing' || row.state === 'passed') ? (
        <Button size="sm" variant="ghost" onClick={() => void go(() => handoff(id, { action: 'take_over' }), 'Taken over')}>
          Take over
        </Button>
      ) : null}
      {id && row.state === 'ready_to_post' && !manager ? (
        <Button size="sm" variant="ghost" onClick={() => onPublish(id)} data-testid="member-publish">
          Publish
        </Button>
      ) : null}
      {id ? (
        <Button size="sm" variant="ghost" render={<Link to="/studio/videos/$id" params={{ id }} />}>
          Watch
        </Button>
      ) : null}
    </span>
  );
}

function TeamTable({ view, manager, mine }: { view: TeamView; manager: boolean; mine?: boolean }) {
  const qc = useQueryClient();
  const [state, setState] = React.useState<string>('all');
  const [begin, setBegin] = React.useState<string | null>(null);
  const [publish, setPublish] = React.useState<string | null>(null);
  const [back, setBack] = React.useState<string | null>(null);
  const [note, setNote] = React.useState('');
  const rows = view.rows.filter((r) => state === 'all' || r.state === state);
  const columns: ColumnDef<Row, unknown>[] = [
    { accessorKey: 'name', header: 'Video or shoot' },
    ...(mine ? [] : [{ accessorKey: 'member', header: 'Member', cell: ({ row }: { row: { original: Row } }) => row.original.member ?? 'Nobody' } as ColumnDef<Row, unknown>]),
    { accessorKey: 'state', header: 'State', cell: ({ row }) => <Badge size="xs">{STATE_LABEL[row.original.state] ?? row.original.state}</Badge> },
    { accessorKey: 'since', header: 'Since', cell: ({ row }) => age(row.original.since) ?? '' },
    { accessorKey: 'version', header: 'Version', cell: ({ row }) => (row.original.version != null ? `v${row.original.version}` : '') },
    { id: 'actions', header: '', cell: ({ row }) => <RowActions row={row.original} manager={manager} onBegin={setBegin} onPublish={setPublish} onSendBack={setBack} /> },
  ];
  const label = STATE_LABEL[state]?.toLowerCase();
  return (
    <div className="flex flex-col gap-3">
      <ToggleGroup size="sm" value={[state]} onValueChange={(v) => v[0] && setState(String(v[0]))} aria-label="State">
        <ToggleGroupItem value="all">All</ToggleGroupItem>
        {STATES.map((s) => (
          <ToggleGroupItem key={s.id} value={s.id}>
            {s.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <DataTable columns={columns} data={rows} caption="Handoffs" getRowId={(r) => `${r.edit_id ?? r.shoot_id}`} emptyText={state === 'all' ? 'Nothing handed off yet.' : `Nothing ${label}`} />
      {begin ? <BeginEditDialog open onOpenChange={(o) => (!o ? setBegin(null) : undefined)} shootIds={[begin]} /> : null}
      {publish ? <MemberPublishDialog open onOpenChange={(o) => (!o ? setPublish(null) : undefined)} editId={publish} /> : null}
      <Dialog open={!!back} onOpenChange={(o) => (!o ? setBack(null) : undefined)}>
        <DialogContent data-testid="send-back-dialog">
          <DialogHeader>
            <DialogTitle>Send back</DialogTitle>
            <DialogDescription>The member sees your note with the edit.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} autosize aria-label="Note for the member" />
          </DialogBody>
          <DialogFooter>
            <Button
              variant="primary"
              disabled={!note.trim()}
              onClick={() =>
                back &&
                void handoff(back, { action: 'send_back', note: note.trim() }).then(
                  () => (toast({ title: 'Sent back', tone: 'ok' }), setBack(null), setNote(''), qc.invalidateQueries({ queryKey: studioKeys.all })),
                  (e) => toast({ title: messageOf(e), tone: 'err' }),
                )
              }
            >
              Send back
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Team (§3.16, manager+): no columns, a data-table of handoffs with a state filter, the members, the log. */
export function TeamSheet() {
  const q = useQuery(teamQuery);
  const { role } = useStudioRole();
  // The Studio agent works beside the members (W09-64): M02's built-in, drawn as its W05 avatar.
  const agents = useQuery(agentsQuery);
  const studioAgent = agents.data?.find((a) => a.builtin && a.slug === 'studio') ?? null;
  return (
    <>
      <SheetHeader>
        <SheetTitle>Team</SheetTitle>
        <SheetDescription>Edits and shoots handed to members, and where each one is.</SheetDescription>
      </SheetHeader>
      <SheetBody className="flex flex-col gap-5" data-testid="team-sheet">
        {studioAgent ? (
          <Item size="sm" data-testid="team-studio-agent" data-agent-id={studioAgent.id}>
            <AgentAvatar agent={{ ...studioAgent, builtin_key: 'studio' }} size="sm" decorative derive={{ status: studioAgent.status }} />
            <ItemContent>
              <ItemTitle className="flex items-center gap-2">
                {studioAgent.name}
                <Badge size="xs" variant="outline">
                  Agent
                </Badge>
              </ItemTitle>
              <ItemDescription>{studioAgent.role || 'Edits, renders and answers in Studio chat'}</ItemDescription>
            </ItemContent>
          </Item>
        ) : null}
        {q.isPending ? (
          <Skeleton lines={5} />
        ) : q.error ? (
          <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />
        ) : !q.data.members.length ? (
          <Empty data-testid="no-members">
            <EmptyHeader>
              <EmptyTitle>Invite a member in Settings to hand off edits.</EmptyTitle>
              <EmptyDescription>Members edit on cloud workers and send their cuts for approval.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" render={<Link to="/settings/people" />}>
                Settings
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <>
            <TeamTable view={q.data} manager={atLeast(role, 'manager')} />
            <ItemGroup data-testid="team-members">
              {q.data.members.map((m) => (
                <Item key={m.user_id} size="sm">
                  <Avatar size="sm">
                    <AvatarFallback>{initials(m.name)}</AvatarFallback>
                  </Avatar>
                  <ItemContent>
                    <ItemTitle className="flex items-center gap-2">
                      {m.name}
                      <Badge size="xs" variant="outline">
                        {m.role}
                      </Badge>
                    </ItemTitle>
                    <ItemDescription>
                      {m.active_jobs} active {m.active_jobs === 1 ? 'job' : 'jobs'}
                    </ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
            {q.data.log.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>What</TableHead>
                    <TableHead>Note</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {q.data.log.slice(0, 50).map((h) => (
                    <TableRow key={h.id}>
                      <TableCell>{age(h.created_at)}</TableCell>
                      <TableCell>
                        {h.action.replace(/_/g, ' ')}
                        {h.version != null ? ` v${h.version}` : ''}
                      </TableCell>
                      <TableCell>{h.note ?? ''}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}
          </>
        )}
      </SheetBody>
    </>
  );
}

/** My work (§3.16): a member on /studio gets their own handoffs, and no composer (SC6). */
export function MyWork() {
  const q = useQuery(teamQuery);
  return (
    <div className="flex flex-col gap-4" data-testid="my-work">
      <Card padding="md">
        <CardHeader>
          <CardTitle>My work</CardTitle>
        </CardHeader>
        <CardContent className="pt-3">{q.isPending ? <Skeleton lines={3} /> : q.error ? <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} /> : <TeamTable view={q.data} manager={false} mine />}</CardContent>
      </Card>
      <Muted>Studio chat is for reviewers in this version.</Muted>
    </div>
  );
}
