import * as React from 'react';
import { Link, createFileRoute, useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, Form } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { z } from 'zod';
import { authSearch, safeRedirect, signUp } from '@/lib/session';
import { forgetInviteToken, readInviteToken, rememberInviteToken } from '@/modules/settings/join';
import { redeemInvite } from '@/modules/settings/api';
import { BrandMark } from '../shell/brand-mark';

/**
 * `/register` (SPEC §7.2): upstream `sign-up/email`, which needs a name as
 * well as an email and password. The library `login` block has no name field,
 * so this composes the library page, card, field, input and button parts.
 *
 * Sign-up is invite-only after an install's first account (W01-SEC-02b).
 * The invite comes from `?invite=` (the account is made, then the workspace
 * joined here) or from /join's stored token (then /join accepts it). A
 * refusal says an invite is needed.
 */
const registerSearch = authSearch.extend({
  invite: z.string().max(200).optional().catch(undefined),
});

export const Route = createFileRoute('/register')({
  validateSearch: registerSearch,
  component: RegisterPage,
});

function RegisterPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { redirect, invite: inviteParam } = Route.useSearch();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [needsInvite, setNeedsInvite] = React.useState(false);
  return (
    <Page className="min-h-dvh max-w-[440px] justify-center">
      <BrandMark size={32} />
      <PageHeader title="Create your account" caption="for FounderOS" />
      <PageBody>
        <Card>
          <Form
            data-testid="register-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget as HTMLFormElement);
              setError(null);
              setNeedsInvite(false);
              setBusy(true);
              const invite = inviteParam ?? readInviteToken() ?? undefined;
              try {
                await signUp(queryClient, {
                  name: String(data.get('name') ?? '').trim(),
                  email: String(data.get('email') ?? '').trim(),
                  password: String(data.get('password') ?? ''),
                  ...(invite ? { invite } : {}),
                });
                if (inviteParam) {
                  // Joined straight from an invite link: take the workspace now.
                  try {
                    await redeemInvite(inviteParam);
                    forgetInviteToken();
                  } catch {
                    rememberInviteToken(inviteParam);
                    await router.navigate({ to: '/join', replace: true });
                    return;
                  }
                }
                await router.navigate({ href: safeRedirect(redirect) ?? '/', replace: true });
              } catch (err) {
                setNeedsInvite(!!err && typeof err === 'object' && (err as { code?: unknown }).code === 'cannot_sign_up');
                setError(err instanceof Error ? err.message : String(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            <FieldGroup>
              <Field name="name">
                <FieldLabel>Name</FieldLabel>
                <Input name="name" autoComplete="name" required />
                <FieldError match="valueMissing">Enter your name.</FieldError>
              </Field>
              <Field name="email">
                <FieldLabel>Email</FieldLabel>
                <Input type="email" name="email" autoComplete="email" required />
                <FieldError match="valueMissing">Enter your email.</FieldError>
                <FieldError match="typeMismatch">That isn&apos;t an email address.</FieldError>
              </Field>
              <Field name="password">
                <FieldLabel>Password</FieldLabel>
                <Input type="password" name="password" autoComplete="new-password" minLength={8} required />
                <FieldDescription>Eight characters or more, with an upper and a lower case letter, a digit and a symbol.</FieldDescription>
                <FieldError match="valueMissing">Choose a password.</FieldError>
                <FieldError match="tooShort">Use eight characters or more.</FieldError>
              </Field>
            </FieldGroup>
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
            {needsInvite ? (
              <p data-testid="register-invite-needed" className="m-0 text-cap text-g-muted">
                Open the invite link you were sent, or ask the owner to invite this email from Settings, People.
              </p>
            ) : null}
            <Button type="submit" variant="primary" size="lg" busy={busy} className="w-full">
              Create account
            </Button>
            <p className="m-0 text-center text-cap text-g-muted">
              Already have an account?{' '}
              <Button variant="link" render={<Link to="/login" search={{ redirect }} />}>
                Sign in
              </Button>
            </p>
          </Form>
        </Card>
      </PageBody>
    </Page>
  );
}
