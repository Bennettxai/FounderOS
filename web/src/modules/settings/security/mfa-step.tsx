import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel, Form } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputOTP } from '@/components/ui/input-otp';
import { ApiError } from '@/lib/api-error';
import { verifyMfa } from '@/lib/session';

/**
 * The second step of a sign-in with two-step sign-in on (W01-SEC-06b): a
 * 6-digit code from the authenticator app, or one of the recovery codes.
 * Drawn as the sign-in card is, from kit pieces.
 */
export function MfaStep({ challenge, mark, onDone, onBack }: { challenge: string; mark: React.ReactNode; onDone: () => void | Promise<void>; onBack: () => void }) {
  const queryClient = useQueryClient();
  const [mode, setMode] = React.useState<'totp' | 'recovery'>('totp');
  const [code, setCode] = React.useState('');
  const [recovery, setRecovery] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [expired, setExpired] = React.useState(false);
  const box = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (mode === 'totp') box.current?.querySelector('input')?.focus();
  }, [mode]);

  const submit = async (value: string) => {
    if (busy || !value) return;
    setBusy(true);
    setError(null);
    try {
      await verifyMfa(queryClient, challenge, value);
      await onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'challenge_expired') setExpired(true);
      setError(err instanceof Error ? err.message : String(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh w-full items-center justify-center p-6" data-testid="mfa-step">
      <div data-glass="float" className="glass-float glass-materialise flex w-full max-w-[400px] flex-col gap-6 rounded-card p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          {mark}
          <div>
            <h1 className="m-0 text-[22px] font-light text-g-ink">{mode === 'totp' ? 'Enter the code' : 'Use a recovery code'}</h1>
            <p className="m-0 mt-1 text-cap text-g-muted">
              {mode === 'totp' ? 'The 6-digit code from your authenticator app' : 'One of the ten codes you saved when you set up two-step sign-in. Each works once.'}
            </p>
          </div>
        </div>
        {expired ? (
          <div className="flex flex-col gap-4">
            <ErrorLine live>{error}</ErrorLine>
            <Button variant="primary" size="lg" className="w-full" onClick={onBack}>
              Sign in again
            </Button>
          </div>
        ) : mode === 'totp' ? (
          <Form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(code);
            }}
          >
            <div ref={box} className="flex justify-center">
              <InputOTP length={6} value={code} onValueChange={setCode} onValueComplete={(v) => void submit(v)} invalid={Boolean(error)} aria-label="Two-step code" />
            </div>
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
            <Button type="submit" variant="primary" size="lg" busy={busy} disabled={code.length < 6} disabledReason="Enter all 6 digits" className="w-full">
              Verify
            </Button>
          </Form>
        ) : (
          <Form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(recovery.trim());
            }}
          >
            <Field name="recovery">
              <FieldLabel>Recovery code</FieldLabel>
              <Input name="recovery" autoComplete="off" spellCheck={false} placeholder="xxxxx-xxxxx" value={recovery} onChange={(e) => setRecovery(e.currentTarget.value)} />
            </Field>
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
            <Button type="submit" variant="primary" size="lg" busy={busy} disabled={recovery.trim().length < 10} disabledReason="Enter the whole code" className="w-full">
              Verify
            </Button>
          </Form>
        )}
        {expired ? null : (
          <div className="flex flex-col gap-1">
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => {
                setError(null);
                setMode(mode === 'totp' ? 'recovery' : 'totp');
              }}
            >
              {mode === 'totp' ? 'Use a recovery code instead' : 'Use the authenticator app instead'}
            </Button>
            <Button variant="ghost" className="w-full" onClick={onBack}>
              Back
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
