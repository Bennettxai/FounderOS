import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { setReauthHandler } from '@/api/reauth';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel, Form } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputOTP } from '@/components/ui/input-otp';
import { mfaStatusQuery, reauth } from '@/lib/mfa';
import { useSession } from '@/lib/session';

/**
 * "Confirm it's you" (W01-SEC-06e). Owner transfer, workspace delete, role
 * changes, connection keys, exports and turning two-step sign-in off need a
 * sign-in in the last ten minutes; the server answers 401 reauth_required
 * otherwise, and the API client opens this dialog and sends the request
 * again once the person has confirmed. Mounted once, in the root.
 */
export function ReauthDialog() {
  const session = useSession();
  const signedIn = Boolean(session.data);
  const mfa = useQuery({ ...mfaStatusQuery, enabled: signedIn });
  const [open, setOpen] = React.useState(false);
  const [password, setPassword] = React.useState('');
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const settle = React.useRef<((ok: boolean) => void) | null>(null);
  const withCode = Boolean(mfa.data?.enrolled);

  React.useEffect(() => {
    if (!signedIn) return;
    setReauthHandler(
      () =>
        new Promise<boolean>((resolve) => {
          settle.current?.(false);
          settle.current = resolve;
          setPassword('');
          setCode('');
          setError(null);
          setOpen(true);
        }),
    );
    return () => setReauthHandler(null);
  }, [signedIn]);

  const finish = (ok: boolean) => {
    settle.current?.(ok);
    settle.current = null;
    setOpen(false);
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await reauth({ password: password || undefined, code: withCode ? code : undefined });
      finish(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : finish(false))}>
      <DialogContent size="sm" data-testid="reauth-dialog">
        <DialogHeader>
          <DialogTitle>Confirm it&apos;s you</DialogTitle>
          <DialogDescription>
            {withCode ? 'Enter your password and a code from your authenticator app to do this.' : 'Enter your password to do this.'} You won&apos;t be asked again for 10
            minutes.
          </DialogDescription>
        </DialogHeader>
        <Form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogBody className="flex flex-col gap-4">
            <Field name="reauth-password">
              <FieldLabel>Password</FieldLabel>
              <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
            </Field>
            {withCode ? (
              <div className="flex flex-col gap-2">
                <span className="text-cap text-g-muted">Code</span>
                <InputOTP length={6} value={code} onValueChange={setCode} invalid={Boolean(error)} aria-label="Two-step code" />
              </div>
            ) : null}
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => finish(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy} disabled={withCode && code.length < 6} disabledReason="Enter all 6 digits">
              Confirm
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
