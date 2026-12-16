import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { LoginBlock } from '@/components/login';
import { BrandMark } from '@/app/shell/brand-mark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { KeyValue } from '@/components/ui/item';
import { Page, PageBody } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { signIn, useSession } from '@/lib/session';
import { WORKSPACES_KEY, switchWorkspace } from '@/lib/workspaces';
import { SettingsError, peekInvite, redeemInvite } from './api';
import { ROLE_LABEL, day } from './model';

/**
 * Invite links (§3.10). /join/:token stores the token for this tab and swaps
 * the address to /join at once, so the token leaves the history; /join reads
 * it back. The token lives in sessionStorage only (one tab, gone on close).
 */
const KEY = 'fos-invite-token';

export function rememberInviteToken(token: string): void {
  try {
    sessionStorage.setItem(KEY, token);
  } catch {
    memory = token;
  }
}

let memory: string | null = null;

export function readInviteToken(): string | null {
  try {
    return sessionStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function forgetInviteToken(): void {
  memory = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing stored */
  }
}

/** /join/:token: keep the token, drop it from the address. */
export function JoinWithToken({ token }: { token: string }) {
  const navigate = useNavigate();
  React.useLayoutEffect(() => {
    rememberInviteToken(token);
    window.history.replaceState(window.history.state, '', '/join');
    void navigate({ to: '/join', replace: true });
  }, [token, navigate]);
  return null;
}

function DeadLink() {
  return (
    <Empty data-testid="invite-dead">
      <EmptyHeader>
        <EmptyTitle>This invite link doesn't work. Ask for a new one.</EmptyTitle>
        <EmptyDescription>It may have been used, revoked or expired.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="ghost" render={<Link to="/" />}>
          Go to Home
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** /join: the invite summary, then Accept (signed in) or sign in first. */
export function JoinPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const session = useSession();
  const [token] = React.useState(readInviteToken);
  const peekKey = ['invite', 'peek', token] as const;
  const peek = useQuery({ queryKey: peekKey, queryFn: () => peekInvite(token ?? ''), enabled: !!token, retry: false, staleTime: Infinity });
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [dead, setDead] = React.useState(false);

  const accept = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const out = await redeemInvite(token);
      forgetInviteToken();
      // The switch refetches active queries. Drop the spent token and stale membership list first.
      qc.removeQueries({ queryKey: peekKey });
      qc.removeQueries({ queryKey: WORKSPACES_KEY });
      await switchWorkspace(qc, out.workspace_id);
      await navigate({ to: '/' });
    } catch (err) {
      if (err instanceof SettingsError && err.status === 404) {
        forgetInviteToken();
        setDead(true);
      } else setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (!token || dead || (peek.error instanceof SettingsError && peek.error.status === 404)) body = <DeadLink />;
  else if (peek.isPending) body = <Skeleton lines={4} />;
  else if (peek.error || !peek.data) body = <ErrorLine live>{peek.error?.message ?? 'The invite could not be read.'}</ErrorLine>;
  else {
    const p = peek.data;
    body = (
      <div className="flex flex-col gap-4">
        <Card data-testid="invite-summary">
          <CardHeader>
            <CardTitle>Join {p.workspace_name}</CardTitle>
            <CardDescription>{p.invited_by_name} invited you.</CardDescription>
          </CardHeader>
          <CardContent>
            <KeyValue
              items={[
                { label: 'Workspace', value: p.workspace_name },
                { label: 'Role', value: <Badge tone="accent">{ROLE_LABEL[p.role]}</Badge> },
                { label: 'Invited by', value: p.invited_by_name },
                { label: 'Expires', value: day(p.expires_at) },
                ...(p.email_hint ? [{ label: 'For', value: p.email_hint }] : []),
              ]}
            />
            {error ? <ErrorLine live>{error}</ErrorLine> : null}
          </CardContent>
          {session.data ? (
            <CardFooter>
              <Button variant="primary" busy={busy} onClick={() => void accept()}>
                Accept
              </Button>
            </CardFooter>
          ) : null}
        </Card>
        {!session.data ? (
          <LoginBlock
            brand={{ name: 'FounderOS', mark: <BrandMark size={32} /> }}
            title="Sign in to accept"
            onSubmit={async (credentials) => {
              await signIn(qc, credentials);
              await accept();
            }}
            footer={
              <>
                No account yet?{' '}
                <Button variant="link" render={<Link to="/register" search={{ redirect: '/join' }} />}>
                  Create one
                </Button>
              </>
            }
          />
        ) : null}
      </div>
    );
  }
  return (
    <Page data-module="join">
      <PageBody className="mx-auto w-full max-w-[520px]">{body}</PageBody>
    </Page>
  );
}
