import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { SettingsCard } from '@/components/settings';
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
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemContent, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { WORKSPACES_KEY } from '@/lib/workspaces';
import { deleteWorkspace, isConfirmRequired, keys, leaveWorkspace, membersQuery, transferOwnership, type DeleteStatement } from '../api';
import { reasonFor } from '../model';
import { useViewerRole } from '../shared';

type Ask = { title: string; message: string; run: (typed: string) => Promise<unknown>; typed?: { label: string; expect: string }; counts?: DeleteStatement; verb: string };

/** The 412 first, then the dialog states the loss; the action resends with confirm. */
async function ask(first: () => Promise<unknown>, onAsk: (message: string, detail: unknown) => void) {
  try {
    await first();
  } catch (err) {
    if (isConfirmRequired(err)) {
      onAsk(err.message, err.detail);
      return;
    }
    throw err;
  }
}

export function DangerTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { role, userId } = useViewerRole();
  const members = useQuery(membersQuery);
  const [dialog, setDialog] = React.useState<Ask | null>(null);
  const [typed, setTyped] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [target, setTarget] = React.useState<string>('');
  const isOwner = role === 'owner';
  const admins = (members.data ?? []).filter((m) => m.role === 'admin' && m.user_id !== userId);
  const open = (a: Ask) => {
    setTyped('');
    setDialog(a);
  };
  const guard = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const afterLeaving = async () => {
    await qc.invalidateQueries({ queryKey: WORKSPACES_KEY });
    await navigate({ to: '/' });
  };
  return (
    <>
      <SettingsCard title="Leave this workspace" description="You lose access now. You need a new invite to come back.">
        <div>
          <Button
            variant="danger"
            size="sm"
            onClick={() =>
              guard(() =>
                ask(
                  () => leaveWorkspace(false),
                  (message) =>
                    open({
                      title: 'Leave this workspace?',
                      message,
                      verb: 'Leave',
                      run: async () => {
                        await leaveWorkspace(true);
                        await afterLeaving();
                      },
                    }),
                ),
              )
            }
          >
            Leave workspace
          </Button>
        </div>
      </SettingsCard>
      <SettingsCard title="Transfer ownership" description="Ownership goes to an admin. You become an admin.">
        <Field disabled={!isOwner}>
          <FieldLabel>New owner</FieldLabel>
          <Select value={target} onValueChange={(v) => setTarget(String(v))} disabled={!isOwner || admins.length === 0}>
            <SelectTrigger aria-label="New owner">
              <SelectValue placeholder={admins.length ? 'Pick an admin' : 'No admins yet'} />
            </SelectTrigger>
            <SelectContent>
              {admins.map((m) => (
                <SelectItem key={m.user_id} value={m.user_id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {admins.length === 0 ? <FieldDescription>Make someone an admin in People first.</FieldDescription> : null}
        </Field>
        <div>
          <Button
            variant="danger"
            size="sm"
            disabled={!isOwner || !target}
            disabledReason={!isOwner ? reasonFor('owner', 'transfer ownership') : !target ? 'Pick an admin first' : undefined}
            onClick={() => {
              const m = admins.find((a) => a.user_id === target);
              if (!m) return;
              void guard(() =>
                ask(
                  () => transferOwnership(m.user_id, '', false),
                  (message) =>
                    open({
                      title: `Make ${m.name} the owner?`,
                      message,
                      verb: 'Transfer ownership',
                      typed: { label: `Type ${m.name} to confirm`, expect: m.name },
                      run: async (name) => {
                        await transferOwnership(m.user_id, name, true);
                        await qc.invalidateQueries({ queryKey: keys.all });
                        toast.success(`${m.name} is now the owner`);
                      },
                    }),
                ),
              );
            }}
          >
            Transfer ownership
          </Button>
        </div>
      </SettingsCard>
      <SettingsCard title="Delete this workspace" description="Deletes everything in it for everyone, and the services it created. It can't be undone.">
        <div>
          <Button
            variant="danger"
            size="sm"
            disabled={!isOwner}
            disabledReason={isOwner ? undefined : reasonFor('owner', 'delete the workspace')}
            onClick={() =>
              guard(() =>
                ask(
                  () => deleteWorkspace('', false),
                  (message, detail) => {
                    const st = detail as DeleteStatement | undefined;
                    open({
                      title: 'Delete this workspace?',
                      message,
                      verb: 'Delete workspace',
                      counts: st,
                      typed: st?.slug ? { label: `Type ${st.slug} to confirm`, expect: st.slug } : undefined,
                      run: async (slug) => {
                        await deleteWorkspace(slug, true);
                        toast.success('The workspace is being deleted');
                        await afterLeaving();
                      },
                    });
                  },
                ),
              )
            }
          >
            Delete workspace
          </Button>
        </div>
      </SettingsCard>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      <AlertDialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)} tone="danger">
        <AlertDialogContent data-testid="danger-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog?.title}</AlertDialogTitle>
            <AlertDialogDescription>{dialog?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          {dialog?.counts && (dialog.counts.counts.length || dialog.counts.external.length) ? (
            <ItemGroup divided>
              {dialog.counts.counts.map((c) => (
                <Item key={c.noun} size="sm">
                  <ItemContent>
                    <ItemTitle>
                      {c.count} {c.noun}
                    </ItemTitle>
                  </ItemContent>
                </Item>
              ))}
              {dialog.counts.external.map((x) => (
                <Item key={x} size="sm">
                  <ItemContent>
                    <ItemTitle>{x}</ItemTitle>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          ) : null}
          {dialog?.typed ? (
            <Field>
              <FieldLabel>{dialog.typed.label}</FieldLabel>
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type to confirm" autoComplete="off" />
            </Field>
          ) : (
            <Muted>This can't be undone.</Muted>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              disabled={!!dialog?.typed && typed.trim() !== dialog.typed.expect}
              onAction={async () => {
                if (!dialog) return;
                await dialog.run(typed.trim());
              }}
            >
              {dialog?.verb ?? 'Confirm'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
