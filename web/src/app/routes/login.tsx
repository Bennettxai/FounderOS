import * as React from 'react';
import { Link, createFileRoute, useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { LoginBlock } from '@/components/login';
import { Button } from '@/components/ui/button';
import { authSearch, safeRedirect, signIn } from '@/lib/session';
import { MfaStep } from '@/modules/settings/security/mfa-step';
import { BrandMark } from '../shell/brand-mark';

/**
 * `/login?redirect=` (SPEC §7.2): the library login block on upstream email
 * sign-in. With two-step sign-in on (W01-SEC-06b) the password answers a
 * challenge and the code step follows; Google and the desktop app arrive
 * here with `?challenge=` for the same step.
 */
export const Route = createFileRoute('/login')({
  validateSearch: authSearch,
  component: LoginPage,
});

function LoginPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { redirect, challenge: fromLink } = Route.useSearch();
  const [challenge, setChallenge] = React.useState<string | null>(fromLink ?? null);
  const done = async () => {
    await router.navigate({ href: safeRedirect(redirect) ?? '/', replace: true });
  };
  if (challenge) {
    return (
      <MfaStep
        challenge={challenge}
        mark={<BrandMark size={32} />}
        onDone={done}
        onBack={() => {
          setChallenge(null);
          if (fromLink) void router.navigate({ to: '/login', search: { redirect }, replace: true });
        }}
      />
    );
  }
  return (
    <LoginBlock
      brand={{ name: 'FounderOS', mark: <BrandMark size={32} /> }}
      title="Sign in"
      caption="to FounderOS"
      onSubmit={async (credentials) => {
        const r = await signIn(queryClient, credentials);
        if ('challenge' in r) {
          setChallenge(r.challenge);
          return;
        }
        await done();
      }}
      footer={
        <>
          New to FounderOS?{' '}
          <Button variant="link" render={<Link to="/register" search={{ redirect }} />}>
            Create an account
          </Button>
        </>
      }
    />
  );
}
