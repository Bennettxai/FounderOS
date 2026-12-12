'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldGroup, FieldLabel, Form } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ErrorLine } from '@/components/ui/error-line';
import { Separator } from '@/components/ui/separator';
import { InputOTP } from '@/components/ui/input-otp';

/**
 * Login block (SPEC §15.2.3): a float-frosted card on the ground. The submit
 * handler owns auth: return a Promise, throw an Error to show its message.
 * Return `{ next: 'otp' }` to ask for a one-time code; `onVerify` checks it.
 */
export type LoginNext = { next: 'otp'; /** Where the code went, e.g. "s•••@example.com". */ destination?: string };
export type LoginProvider = { id: string; label: string; icon?: React.ReactNode; onClick: () => void };

export type LoginBlockProps = {
  brand: { name: string; mark?: React.ReactNode };
  title?: string;
  caption?: string;
  onSubmit: (credentials: { email: string; password: string }) => Promise<void | LoginNext> | void | LoginNext;
  /** Second step: check the one-time code. Throw an Error to show its message. */
  onVerify?: (code: string) => Promise<void> | void;
  /** Cells in the one-time code (default 6). */
  otpLength?: number;
  providers?: LoginProvider[];
  forgotHref?: string;
  footer?: React.ReactNode;
  className?: string;
};

export function LoginBlock({ brand, title = 'Sign in', caption, onSubmit, onVerify, otpLength = 6, providers = [], forgotHref, footer, className }: LoginBlockProps) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [otp, setOtp] = React.useState<LoginNext | null>(null);
  const [code, setCode] = React.useState('');
  const otpBox = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (otp) otpBox.current?.querySelector('input')?.focus();
  }, [otp]);
  const run = async (fn: () => Promise<void | LoginNext> | void | LoginNext) => {
    setError(null);
    setBusy(true);
    try {
      const next = await fn();
      if (next && next.next === 'otp') {
        setCode('');
        setOtp(next);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const verify = (value: string) => {
    if (busy || value.length < otpLength) return;
    void run(() => onVerify?.(value));
  };
  return (
    <div className={['flex min-h-dvh w-full items-center justify-center p-6', className].filter(Boolean).join(' ')}>
      <div data-glass="float" className="glass-float glass-materialise flex w-full max-w-[400px] flex-col gap-6 rounded-card p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          {brand.mark ?? <span aria-hidden className="size-8 rounded-[10px] bg-g-accent shadow-[0_0_16px_var(--gl-glow)]" />}
          <div>
            <h1 className="m-0 text-[22px] font-light text-g-ink">{otp ? 'Enter the code' : title}</h1>
            <p className="m-0 mt-1 text-cap text-g-muted">{otp ? (otp.destination ? `We sent a ${otpLength}-digit code to ${otp.destination}` : `Enter the ${otpLength}-digit code`) : (caption ?? `to ${brand.name}`)}</p>
          </div>
        </div>
        {otp ? (
          <Form
            onSubmit={(e) => {
              e.preventDefault();
              verify(code);
            }}
          >
            <div ref={otpBox} className="flex justify-center">
              <InputOTP length={otpLength} value={code} onValueChange={setCode} onValueComplete={verify} invalid={Boolean(error)} aria-label="Sign-in code" />
            </div>
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
            <Button type="submit" variant="primary" size="lg" busy={busy} disabled={code.length < otpLength} disabledReason={`Enter all ${otpLength} digits`} className="w-full">
              Verify
            </Button>
            <Button
              variant="ghost"
              className="w-full"
              onClick={() => {
                setOtp(null);
                setError(null);
              }}
            >
              Back
            </Button>
          </Form>
        ) : null}
        <Form
          // kept mounted under the code step so Back returns to the filled-in email
          className={otp ? 'hidden' : undefined}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget as HTMLFormElement);
            void run(() => onSubmit({ email: String(data.get('email') ?? ''), password: String(data.get('password') ?? '') }));
          }}
        >
          <FieldGroup>
            <Field name="email">
              <FieldLabel>Email</FieldLabel>
              <Input type="email" name="email" autoComplete="email" required />
              <FieldError match="valueMissing">Enter your email.</FieldError>
              <FieldError match="typeMismatch">That isn&apos;t an email address.</FieldError>
            </Field>
            <Field name="password">
              <div className="flex items-center justify-between">
                <FieldLabel>Password</FieldLabel>
                {forgotHref ? (
                  <a href={forgotHref} className="rounded-[6px] text-cap text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus">
                    Forgot password?
                  </a>
                ) : null}
              </div>
              <Input type="password" name="password" autoComplete="current-password" required />
              <FieldError match="valueMissing">Enter your password.</FieldError>
            </Field>
          </FieldGroup>
          {error && !otp ? <ErrorLine live>{error}</ErrorLine> : null}
          <Button type="submit" variant="primary" size="lg" busy={busy} className="w-full">
            Sign in
          </Button>
        </Form>
        {providers.length && !otp ? (
          <>
            <div className="flex items-center gap-3 text-faint uppercase tracking-wider text-g-muted">
              <Separator className="flex-1" />
              or
              <Separator className="flex-1" />
            </div>
            <div className="flex flex-col gap-2">
              {providers.map((p) => (
                <Button key={p.id} variant="outline" size="lg" className="w-full" onClick={p.onClick}>
                  {p.icon}
                  {p.label}
                </Button>
              ))}
            </div>
          </>
        ) : null}
        {footer ? <div className="text-center text-cap text-g-muted">{footer}</div> : null}
      </div>
    </div>
  );
}
