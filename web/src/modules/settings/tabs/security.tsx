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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { forgetSession, useSession } from '@/lib/session';
import { changePassword, forgotPassword, keys, revokeOtherSessions, revokeSession, sessionsQuery, signOutEverywhere, SettingsError, type SessionRow } from '../api';
import { dateTime, passwordFormSchema } from '../model';
import { TabError, TabLoading } from '../shared';
import { MfaCard } from '../security/mfa-card';

export function SecurityTab() {
  return (
    <>
      <PasswordCard />
      <MfaCard />
      <SessionsCard />
    </>
  );
}

function PasswordCard() {
  const session = useSession();
  const [v, setV] = React.useState({ current: '', next: '', confirm: '' });
  const [touched, setTouched] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [googleOnly, setGoogleOnly] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const parsed = passwordFormSchema.safeParse(v);
  const issue = (k: string) => (touched && !parsed.success ? parsed.error.issues.find((i) => i.path[0] === k)?.message : undefined);
  if (googleOnly) {
    return (
      <SettingsCard title="Password">
        <Muted>This account signs in with Google. Use Forgot password to set one.</Muted>
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              const email = session.data?.user.email;
              if (!email) return;
              try {
                await forgotPassword(email);
                toast.success('Check your email for the reset link');
              } catch (err) {
                toast.error(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            Forgot password
          </Button>
        </div>
      </SettingsCard>
    );
  }
  return (
    <SettingsCard title="Password" description="12 to 128 characters. Changing it signs out your other sessions.">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setTouched(true);
          if (!parsed.success) return;
          setBusy(true);
          setError(null);
          try {
            await changePassword(parsed.data.current, parsed.data.next);
            setV({ current: '', next: '', confirm: '' });
            setTouched(false);
            toast.success('Password changed. Your other sessions are signed out.');
          } catch (err) {
            if (err instanceof SettingsError && err.code === 'google_only') setGoogleOnly(true);
            else setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field invalid={!!issue('current')}>
          <FieldLabel required>Current password</FieldLabel>
          <Input type="password" autoComplete="current-password" value={v.current} onChange={(e) => setV({ ...v, current: e.target.value })} aria-label="Current password" />
          <FieldError match={!!issue('current')}>{issue('current')}</FieldError>
        </Field>
        <Field invalid={!!issue('next')}>
          <FieldLabel required>New password</FieldLabel>
          <Input type="password" autoComplete="new-password" value={v.next} onChange={(e) => setV({ ...v, next: e.target.value })} aria-label="New password" />
          <FieldError match={!!issue('next')}>{issue('next')}</FieldError>
        </Field>
        <Field invalid={!!issue('confirm')}>
          <FieldLabel required>Confirm the new password</FieldLabel>
          <Input type="password" autoComplete="new-password" value={v.confirm} onChange={(e) => setV({ ...v, confirm: e.target.value })} aria-label="Confirm new password" />
          <FieldError match={!!issue('confirm')}>{issue('confirm')}</FieldError>
        </Field>
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
        <div>
          <Button type="submit" variant="primary" busy={busy}>
            Change password
          </Button>
        </div>
      </form>
    </SettingsCard>
  );
}

function SessionsCard() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery(sessionsQuery);
  const [revoke, setRevoke] = React.useState<SessionRow | null>(null);
  const [everywhere, setEverywhere] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  if (q.isPending) return <TabLoading title="Signed-in sessions" />;
  if (q.error || !q.data) return <TabError title="Signed-in sessions" error={q.error} onRetry={() => void q.refetch()} />;
  const others = q.data.filter((s) => !s.current).length;
  return (
    <SettingsCard title="Signed-in sessions" description="Where your account is signed in. Revoking one signs it out at once.">
      <Table data-testid="sessions-table">
        <TableHeader>
          <TableRow>
            <TableHead>Device</TableHead>
            <TableHead>Browser</TableHead>
            <TableHead>IP</TableHead>
            <TableHead>Signed in</TableHead>
            <TableHead>Last active</TableHead>
            <TableHead>Expires</TableHead>
            <TableHead>
              <span className="sr-only">Revoke</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {q.data.map((s) => (
            <TableRow key={s.id} data-session={s.id}>
              <TableCell>
                <span className="inline-flex items-center gap-2">
                  {s.device}
                  {s.current ? <Badge tone="accent">This device</Badge> : null}
                </span>
              </TableCell>
              <TableCell>{s.browser}</TableCell>
              <TableCell>{s.ip ?? 'Not reported'}</TableCell>
              <TableCell>{dateTime(s.created_at)}</TableCell>
              <TableCell>{dateTime(s.last_active_at)}</TableCell>
              <TableCell>{dateTime(s.expires_at)}</TableCell>
              <TableCell>
                {s.current ? null : (
                  <Button size="sm" variant="ghost" onClick={() => setRevoke(s)}>
                    Revoke
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={others === 0}
          disabledReason={others === 0 ? 'No other sessions' : undefined}
          onClick={async () => {
            setError(null);
            try {
              const r = await revokeOtherSessions();
              await qc.invalidateQueries({ queryKey: keys.sessions });
              toast.success(r.revoked === 1 ? 'Signed out 1 other session' : `Signed out ${r.revoked} other sessions`);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        >
          Sign out other sessions
        </Button>
        <Button size="sm" variant="danger" onClick={() => setEverywhere(true)}>
          Sign out everywhere
        </Button>
      </div>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      <AlertDialog open={!!revoke} onOpenChange={(o) => !o && setRevoke(null)} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke this session?</AlertDialogTitle>
            <AlertDialogDescription>
              {revoke?.device}, {revoke?.browser}. It is signed out at once and has to sign in again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              onAction={async () => {
                if (!revoke) return;
                await revokeSession(revoke.id);
                await qc.invalidateQueries({ queryKey: keys.sessions });
              }}
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={everywhere} onOpenChange={setEverywhere} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out everywhere?</AlertDialogTitle>
            <AlertDialogDescription>Every session ends, this one too. You'll sign in again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              onAction={async () => {
                await signOutEverywhere();
                forgetSession(qc);
                await navigate({ to: '/login' });
              }}
            >
              Sign out everywhere
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}
