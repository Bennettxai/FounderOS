import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ErrorLine } from '@/components/ui/error-line';
import { InputOTP } from '@/components/ui/input-otp';
import { QRCode } from '@/components/ui/qr-code';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { beginTotp, confirmTotp, groupKey, mfaStatusQuery, recoveryCodesFile, type TotpSetup } from '@/lib/mfa';
import { useSession } from '@/lib/session';

/**
 * `/mfa` (W01-SEC-06b): turn on two-step sign-in. Owners and admins land
 * here when the server answers 403 mfa_required (master D26); anyone can
 * come from Settings, Security. Frameless and on account routes only, so it
 * works while every workspace route still refuses.
 *
 * Steps: add FounderOS to an authenticator app (the kit QRCode, encoded on
 * the device so the secret never leaves the page, for scanning from a
 * desktop; the otpauth link opens one on a phone; the setup key is for
 * typing in), confirm with a first code,
 * then keep the ten recovery codes, shown once.
 */
export function MfaSetup({ mark, onDone }: { mark: React.ReactNode; onDone: () => void | Promise<void> }) {
  const queryClient = useQueryClient();
  const session = useSession();
  const status = useQuery(mfaStatusQuery);
  const [setup, setSetup] = React.useState<TotpSetup | null>(null);
  const [codes, setCodes] = React.useState<string[] | null>(null);
  const [code, setCode] = React.useState('');
  const [saved, setSaved] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const account = setup?.account ?? session.data?.user.email ?? 'your account';

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      setSetup(await beginTotp());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (value: string) => {
    if (busy || value.length < 6) return;
    setBusy(true);
    setError(null);
    try {
      setCodes(await confirmTotp(queryClient, value));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  const download = () => {
    if (!codes) return;
    const url = URL.createObjectURL(new Blob([recoveryCodesFile(codes, account)], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'founderos-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  let title = 'Two-step sign-in';
  let caption: React.ReactNode = null;
  let body: React.ReactNode;
  if (status.isPending) {
    body = (
      <div className="flex justify-center">
        <Spinner />
      </div>
    );
  } else if (status.isError) {
    body = <ErrorLine live>{status.error instanceof Error ? status.error.message : 'Two-step sign-in could not be read.'}</ErrorLine>;
  } else if (codes) {
    title = 'Keep your recovery codes';
    caption = 'Each one signs you in once if you lose your authenticator app. They are shown only now.';
    body = (
      <div className="flex flex-col gap-4">
        <ol data-testid="mfa-recovery-codes" className="m-0 grid list-none grid-cols-2 gap-2 rounded-nested p-4 font-mono text-body text-g-ink glass-sunk">
          {codes.map((c) => (
            <li key={c} className="text-center tabular-nums">
              {c}
            </li>
          ))}
        </ol>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="flex-1"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(codes.join('\n'));
                toast.success('Recovery codes copied');
              } catch {
                toast.error("The codes couldn't be copied. Download them instead.");
              }
            }}
          >
            Copy
          </Button>
          <Button variant="outline" className="flex-1" onClick={download}>
            Download
          </Button>
        </div>
        <label className="flex items-center gap-2 text-cap text-g-ink">
          <Checkbox checked={saved} onCheckedChange={(v) => setSaved(Boolean(v))} />I saved my recovery codes
        </label>
        <Button variant="primary" size="lg" className="w-full" disabled={!saved} disabledReason="Save the codes first" onClick={() => void onDone()}>
          Continue
        </Button>
      </div>
    );
  } else if (status.data.enrolled) {
    caption = 'Two-step sign-in is on for this account.';
    body = (
      <Button variant="primary" size="lg" className="w-full" onClick={() => void onDone()}>
        Continue
      </Button>
    );
  } else if (!status.data.available) {
    caption = "Two-step sign-in can't be set up on this server yet.";
    body = (
      <p className="m-0 text-cap text-g-muted" data-testid="mfa-not-configured">
        The server needs TOKEN_ENCRYPTION_KEY to store an authenticator secret. Whoever runs this FounderOS server sets it (docs/founderos/SETUP.md).
      </p>
    );
  } else if (!setup) {
    caption = status.data.required
      ? 'You own or administer a workspace, so FounderOS asks for a code from your phone as well as your password.'
      : 'Ask for a code from your phone as well as your password when you sign in.';
    body = (
      <div className="flex flex-col gap-4">
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
        <Button variant="primary" size="lg" busy={busy} className="w-full" onClick={() => void start()}>
          Set up
        </Button>
      </div>
    );
  } else {
    title = 'Add FounderOS to your authenticator app';
    caption = 'Use any authenticator app (1Password, Google Authenticator, Authy). Then type the 6-digit code it shows.';
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-center gap-4" data-testid="mfa-scan">
          <QRCode value={setup.otpauth_uri} label="Scan with your authenticator app" size={152} className="shrink-0" />
          <div className="flex min-w-[180px] flex-1 flex-col gap-2">
            <p className="m-0 text-cap text-g-muted">Scan it with your authenticator app. On a phone, open it in the app instead.</p>
            <Button variant="outline" className="w-full" render={<a href={setup.otpauth_uri} />}>
              Open in your authenticator app
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-faint uppercase tracking-wider text-g-muted">Or type this setup key</span>
          <div className="flex items-center gap-2">
            <code data-testid="mfa-setup-key" className="flex-1 break-all rounded-nested px-3 py-2 font-mono text-cap text-g-ink glass-sunk">
              {groupKey(setup.secret)}
            </code>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(setup.secret);
                  toast.success('Setup key copied');
                } catch {
                  toast.error("The key couldn't be copied.");
                }
              }}
            >
              Copy
            </Button>
          </div>
          <span className="text-faint text-g-muted">
            {account}, time-based, {setup.digits} digits, every {setup.period} seconds
          </span>
        </div>
        <div className="flex justify-center">
          <InputOTP length={6} value={code} onValueChange={setCode} onValueComplete={(v) => void confirm(v)} invalid={Boolean(error)} aria-label="Code from your app" />
        </div>
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
        <Button variant="primary" size="lg" busy={busy} disabled={code.length < 6} disabledReason="Enter all 6 digits" className="w-full" onClick={() => void confirm(code)}>
          Turn on
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh w-full items-center justify-center p-6" data-testid="mfa-setup">
      <div data-glass="float" className="glass-float glass-materialise flex w-full max-w-[440px] flex-col gap-6 rounded-card p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          {mark}
          <div>
            <h1 className="m-0 text-[22px] font-light text-g-ink">{title}</h1>
            {caption ? <p className="m-0 mt-1 text-cap text-g-muted">{caption}</p> : null}
          </div>
        </div>
        {body}
      </div>
    </div>
  );
}
