import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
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
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { MFA_SETUP_PATH, mfaStatusQuery, newRecoveryCodes, removeTotp } from '@/lib/mfa';

/**
 * Settings, Security: two-step sign-in (W01-SEC-06b). Its state, a way to
 * set it up (the /mfa page), new recovery codes and turning it off. The last
 * two need a fresh sign-in (W01-SEC-06e): the re-auth dialog asks first.
 */
export function MfaCard() {
  const queryClient = useQueryClient();
  const status = useQuery(mfaStatusQuery);
  const [codes, setCodes] = React.useState<string[] | null>(null);
  const [confirmOff, setConfirmOff] = React.useState(false);
  const [busy, setBusy] = React.useState<'codes' | null>(null);
  const s = status.data;
  return (
    <SettingsCard title="Two-step sign-in" description="A code from your authenticator app as well as your password. Owners and admins need it.">
      {status.isPending ? <Muted>Reading…</Muted> : null}
      {status.isError ? <ErrorLine>{status.error instanceof Error ? status.error.message : 'Two-step sign-in could not be read.'}</ErrorLine> : null}
      {s ? (
        <div className="flex flex-wrap items-center gap-3" data-testid="mfa-card">
          <Badge tone={s.enrolled ? 'ok' : s.required ? 'warn' : 'neutral'}>{s.enrolled ? 'On' : s.required ? 'Off, required' : 'Off'}</Badge>
          {s.enrolled ? <Muted>{s.recovery_codes_left} of 10 recovery codes left</Muted> : null}
          {!s.available ? <Muted>Not configured on this server (TOKEN_ENCRYPTION_KEY).</Muted> : null}
        </div>
      ) : null}
      {s && !s.enrolled && s.available ? (
        <div>
          <Button size="sm" variant="primary" render={<Link to={MFA_SETUP_PATH} search={{ redirect: '/settings/security' }} />}>
            Set up
          </Button>
        </div>
      ) : null}
      {s?.enrolled ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            busy={busy === 'codes'}
            onClick={async () => {
              setBusy('codes');
              try {
                setCodes(await newRecoveryCodes(queryClient));
              } catch (err) {
                toast.error(err instanceof Error ? err.message : String(err));
              } finally {
                setBusy(null);
              }
            }}
          >
            New recovery codes
          </Button>
          <Button size="sm" variant="outline" onClick={() => setConfirmOff(true)}>
            Turn off
          </Button>
        </div>
      ) : null}
      {codes ? (
        <div className="flex flex-col gap-2">
          <Muted>Your new recovery codes. The old ones no longer work. They are shown only now.</Muted>
          <ol data-testid="mfa-new-codes" className="m-0 grid list-none grid-cols-2 gap-2 rounded-nested p-4 font-mono text-body text-g-ink glass-sunk">
            {codes.map((c) => (
              <li key={c} className="text-center tabular-nums">
                {c}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <AlertDialog open={confirmOff} onOpenChange={setConfirmOff} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off two-step sign-in?</AlertDialogTitle>
            <AlertDialogDescription>
              Your recovery codes stop working.{s?.required ? ' You own or administer a workspace, so FounderOS will ask you to set it up again before you can go on.' : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it on</AlertDialogCancel>
            <AlertDialogAction
              onAction={async () => {
                try {
                  await removeTotp(queryClient);
                  setCodes(null);
                  toast.success('Two-step sign-in is off');
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Turn off
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}
