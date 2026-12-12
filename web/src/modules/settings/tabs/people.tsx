import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Copy, EllipsisVertical } from 'lucide-react';
import { SettingsCard } from '@/components/settings';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import {
  activityQuery,
  changeRole,
  createInvite,
  invitesQuery,
  isConfirmRequired,
  keys,
  matrixQuery,
  membersQuery,
  removeMember,
  revokeInvite,
  type CreatedInvite,
  type Member,
} from '../api';
import {
  INVITE_STATE_LABEL,
  INVITE_STATE_TONE,
  ROLE_LABEL,
  atLeast,
  canManageMember,
  dateTime,
  day,
  grantableRoles,
  inviteFormSchema,
  parseRole,
  reasonFor,
  type InviteForm,
  type Role,
} from '../model';
import { TabError, TabLoading, useViewerRole } from '../shared';

export function PeopleTab() {
  return (
    <>
      <MembersCard />
      <InvitesCard />
      <RolesCard />
    </>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

// ---- members ----

function MembersCard() {
  const qc = useQueryClient();
  const q = useQuery(membersQuery);
  const { role, userId } = useViewerRole();
  const [activityOf, setActivityOf] = React.useState<Member | null>(null);
  const [remove, setRemove] = React.useState<{ m: Member; message: string } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  if (q.isPending) return <TabLoading title="Members" />;
  if (q.error || !q.data) return <TabError title="Members" error={q.error} onRetry={() => void q.refetch()} />;
  const refresh = () => qc.invalidateQueries({ queryKey: keys.all });
  const showEmail = atLeast(role, 'manager');
  const showLastActive = atLeast(role, 'admin');
  const setRole = async (m: Member, next: string) => {
    setError(null);
    try {
      await changeRole(m.user_id, next as 'admin' | 'manager' | 'member');
      await refresh();
      toast.success(`${m.name} is now ${ROLE_LABEL[next as Role] ?? next}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const askRemove = async (m: Member) => {
    setError(null);
    try {
      await removeMember(m.user_id, false);
      await refresh();
    } catch (err) {
      if (isConfirmRequired(err)) setRemove({ m, message: err.message });
      else setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <SettingsCard title="Members" description="Everyone in this workspace and their role.">
      <Table data-testid="members-table">
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            {showEmail ? <TableHead>Email</TableHead> : null}
            <TableHead>Role</TableHead>
            <TableHead>Joined</TableHead>
            {showLastActive ? <TableHead>Last active</TableHead> : null}
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {q.data.map((m) => {
            const target = parseRole(m.role);
            const can = canManageMember(role, target, m.user_id === userId);
            const grantable = grantableRoles(role);
            return (
              <TableRow key={m.user_id} data-member={m.user_id}>
                <TableCell>
                  <span className="inline-flex items-center gap-2">
                    <Avatar size="sm">
                      <AvatarFallback>{initials(m.name)}</AvatarFallback>
                    </Avatar>
                    {m.name}
                    {m.user_id === userId ? <Badge variant="outline">You</Badge> : null}
                  </span>
                </TableCell>
                {showEmail ? <TableCell>{m.email}</TableCell> : null}
                <TableCell>
                  {target === 'owner' || !can.ok ? (
                    <span title={can.reason}>
                      <Badge tone={target === 'owner' ? 'accent' : 'neutral'}>{ROLE_LABEL[target ?? 'member'] ?? m.role}</Badge>
                    </span>
                  ) : (
                    <Select value={m.role} onValueChange={(v) => void setRole(m, String(v))}>
                      <SelectTrigger size="sm" aria-label={`Role of ${m.name}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {grantable.map((r) => (
                          <SelectItem key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </TableCell>
                <TableCell>{day(m.joined_at)}</TableCell>
                {showLastActive ? <TableCell>{m.last_active_at ? dateTime(m.last_active_at) : 'Not reported'}</TableCell> : null}
                <TableCell>
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={`${m.name} actions`} />}>
                      <EllipsisVertical />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem disabled={!showLastActive} disabledReason={showLastActive ? undefined : reasonFor('admin', 'see activity')} onClick={() => setActivityOf(m)}>
                        View activity
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="danger" disabled={!can.ok || m.user_id === userId} disabledReason={can.reason ?? (m.user_id === userId ? 'Leave from the Danger zone' : undefined)} onClick={() => void askRemove(m)}>
                        Remove
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      <ActivitySheet member={activityOf} onClose={() => setActivityOf(null)} />
      <AlertDialog open={!!remove} onOpenChange={(o) => !o && setRemove(null)} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {remove?.m.name}?</AlertDialogTitle>
            <AlertDialogDescription>{remove?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              onAction={async () => {
                if (!remove) return;
                await removeMember(remove.m.user_id, true);
                await refresh();
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}

function ActivitySheet({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const q = useQuery({ ...activityQuery(member?.user_id ?? ''), enabled: !!member });
  return (
    <Sheet open={!!member} onOpenChange={(o) => !o && onClose()}>
      <SheetContent size={480}>
        <SheetHeader>
          <SheetTitle>{member?.name ?? ''}: activity</SheetTitle>
        </SheetHeader>
        <SheetBody>
          {q.isPending ? (
            <Skeleton lines={5} />
          ) : q.error ? (
            <ErrorLine action={<Button size="sm" variant="ghost" onClick={() => void q.refetch()}>Retry</Button>}>{q.error.message}</ErrorLine>
          ) : q.data && q.data.length ? (
            <ItemGroup divided>
              {q.data.map((a) => (
                <Item key={a.id} size="sm">
                  <ItemContent>
                    <ItemTitle>{a.summary || a.type}</ItemTitle>
                    <ItemDescription>{dateTime(a.at)}</ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          ) : (
            <Empty inline>
              <EmptyHeader>
                <EmptyTitle>Nothing yet</EmptyTitle>
              </EmptyHeader>
            </Empty>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

// ---- invites ----

function InvitesCard() {
  const qc = useQueryClient();
  const { role } = useViewerRole();
  const canInvite = atLeast(role, 'manager');
  const q = useQuery({ ...invitesQuery, enabled: canInvite });
  const [open, setOpen] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  if (!canInvite) {
    return (
      <SettingsCard title="Invite links" description="One-time links that let someone join with a set role.">
        <Muted>Managers and admins create and see invite links.</Muted>
        <div>
          <Button size="sm" disabled disabledReason={reasonFor('manager', 'invite people')}>
            New invite
          </Button>
        </div>
      </SettingsCard>
    );
  }
  if (q.isPending) return <TabLoading title="Invite links" />;
  if (q.error || !q.data) return <TabError title="Invite links" error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <SettingsCard title="Invite links" description="One-time links that let someone join with a set role.">
      <div>
        <Button size="sm" onClick={() => setOpen(true)}>
          New invite
        </Button>
      </div>
      {q.data.length === 0 ? (
        <Muted>No invite links yet.</Muted>
      ) : (
        <Table data-testid="invites-table">
          <TableHeader>
            <TableRow>
              <TableHead>Role</TableHead>
              <TableHead>For</TableHead>
              <TableHead>Note</TableHead>
              <TableHead>Created by</TableHead>
              <TableHead>Expires</TableHead>
              <TableHead>State</TableHead>
              <TableHead>
                <span className="sr-only">Revoke</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {q.data.map((i) => (
              <TableRow key={i.id} data-invite={i.id}>
                <TableCell>{ROLE_LABEL[i.role]}</TableCell>
                <TableCell>{i.email_masked ?? 'Anyone with the link'}</TableCell>
                <TableCell>{i.note ?? ''}</TableCell>
                <TableCell>{i.created_by_name}</TableCell>
                <TableCell>{day(i.expires_at)}</TableCell>
                <TableCell>
                  <Badge tone={INVITE_STATE_TONE[i.state]}>{INVITE_STATE_LABEL[i.state]}</Badge>
                </TableCell>
                <TableCell>
                  {i.state === 'open' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        setError(null);
                        try {
                          await revokeInvite(i.id);
                          await qc.invalidateQueries({ queryKey: keys.invites });
                          toast.success('Invite revoked');
                        } catch (err) {
                          setError(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      <NewInviteDialog open={open} onOpenChange={setOpen} viewer={role} />
    </SettingsCard>
  );
}

const DEFAULT_INVITE: InviteForm = { role: 'member', email: '', expires_in_days: 7, note: '' };

/** The New invite dialog (§3.2). Also used by onboarding's Team step. */
export function NewInviteDialog({ open, onOpenChange, viewer }: { open: boolean; onOpenChange: (o: boolean) => void; viewer: Role | null }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">{open ? <NewInviteBody onClose={() => onOpenChange(false)} viewer={viewer} /> : null}</DialogContent>
    </Dialog>
  );
}

function NewInviteBody({ onClose, viewer }: { onClose: () => void; viewer: Role | null }) {
  const qc = useQueryClient();
  const [form, setForm] = React.useState<InviteForm>(DEFAULT_INVITE);
  const [created, setCreated] = React.useState<CreatedInvite | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const parsed = inviteFormSchema.safeParse(form);
  const emailError = !parsed.success ? parsed.error.issues.find((i) => i.path[0] === 'email')?.message : undefined;
  return (
    <>
        <DialogHeader>
          <DialogTitle>{created ? 'Invite link ready' : 'New invite'}</DialogTitle>
          <DialogDescription>
            {created ? 'Send it to the person you are inviting.' : 'A one-time link. It joins one person once, then stops working.'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {created ? (
            <>
              <InputGroup>
                <InputGroupInput readOnly value={created.link} aria-label="Invite link" data-testid="invite-link" />
                <InputGroupAddon align="inline-end">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(created.link);
                        toast.success('Link copied');
                      } catch {
                        toast.error('Copy failed. Select the link and copy it.');
                      }
                    }}
                  >
                    <Copy />
                    Copy
                  </Button>
                </InputGroupAddon>
              </InputGroup>
              <Alert tone="warn">
                <AlertTitle>Copy it now. It can't be shown again.</AlertTitle>
                <AlertDescription>
                  The link opens FounderOS on a computer whose app points at this install's server. Someone on another install can't use it. It expires on {day(created.expires_at)}.
                </AlertDescription>
              </Alert>
            </>
          ) : (
            <>
              <Field>
                <FieldLabel>Role</FieldLabel>
                <Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v as InviteForm['role'] })}>
                  <SelectTrigger aria-label="Invite role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {grantableRoles(viewer).map((r) => (
                      <SelectItem key={r} value={r}>
                        {ROLE_LABEL[r]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel>Expires after</FieldLabel>
                <Select value={String(form.expires_in_days)} onValueChange={(v) => setForm({ ...form, expires_in_days: Number(v) as InviteForm['expires_in_days'] })}>
                  <SelectTrigger aria-label="Expiry">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[1, 7, 14, 30].map((d) => (
                      <SelectItem key={d} value={String(d)}>
                        {d === 1 ? '1 day' : `${d} days`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field invalid={!!emailError}>
                <FieldLabel>Email (optional)</FieldLabel>
                <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="Only this address can use it" aria-label="Invite email" />
                <FieldError match={!!emailError}>{emailError}</FieldError>
              </Field>
              <Field>
                <FieldLabel>Note (optional)</FieldLabel>
                <Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} aria-label="Invite note" />
                <FieldDescription>Only people who manage invites see it.</FieldDescription>
              </Field>
              {error ? <ErrorLine live>{error}</ErrorLine> : null}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {created ? (
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                busy={busy}
                disabled={!parsed.success}
                onClick={async () => {
                  if (!parsed.success) return;
                  setBusy(true);
                  setError(null);
                  try {
                    const v = parsed.data;
                    const out = await createInvite({ role: v.role, expires_in_days: v.expires_in_days, email: v.email || null, note: v.note || null });
                    setCreated(out);
                    await qc.invalidateQueries({ queryKey: keys.invites });
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Create link
              </Button>
            </>
          )}
        </DialogFooter>
    </>
  );
}

// ---- roles ----

function RolesCard() {
  const [open, setOpen] = React.useState(false);
  const q = useQuery({ ...matrixQuery, enabled: open });
  return (
    <SettingsCard title="Roles" description="Owner, admin, manager and member, highest first. Each route and agent tool needs at least the role shown.">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger render={<Button size="sm" variant="ghost" />}>
          <ChevronDown />
          {open ? 'Hide the permission matrix' : 'Show the permission matrix'}
        </CollapsibleTrigger>
        <CollapsibleContent>
          {q.isPending ? (
            <Skeleton lines={6} />
          ) : q.error || !q.data ? (
            <ErrorLine action={<Button size="sm" variant="ghost" onClick={() => void q.refetch()}>Retry</Button>}>{q.error?.message}</ErrorLine>
          ) : (
            <Table data-testid="roles-matrix">
              <TableHeader>
                <TableRow>
                  <TableHead>Permission</TableHead>
                  <TableHead>Module</TableHead>
                  <TableHead>Lowest role</TableHead>
                  <TableHead>Class</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {q.data.routes
                  .filter((r) => r.kind === 'session' || r.kind === 'public')
                  .map((r) => (
                    <TableRow key={`${r.method} ${r.path}`}>
                      <TableCell>
                        <code>{r.perm}</code>
                      </TableCell>
                      <TableCell>{r.module}</TableCell>
                      <TableCell>{r.min ? ROLE_LABEL[r.min] : r.kind === 'public' ? 'Invite link' : ''}</TableCell>
                      <TableCell>
                        <Badge>{r.class}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                {q.data.tools.map((t) => (
                  <TableRow key={t.tool}>
                    <TableCell>
                      <code>{t.tool}</code>
                    </TableCell>
                    <TableCell>{t.module}</TableCell>
                    <TableCell>Agent tool</TableCell>
                    <TableCell>
                      <Badge>{t.class}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CollapsibleContent>
      </Collapsible>
    </SettingsCard>
  );
}
