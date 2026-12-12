import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Kbd } from '@/components/ui/kbd';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { H4, Muted, P } from '@/components/ui/typography';
import { NAV_ITEMS } from '@/app/nav';
import {
  atLeast,
  connectionKeys,
  connectionQuery,
  disconnectOAuth,
  isConfirmRequired,
  putConfig,
  putSecrets,
  removeSecret,
  repairOE,
  startOAuth,
  testConnection,
  type Detail,
  type Field as FieldView,
  type Role,
} from './api';
import { fieldPlaceholder, lastCheckLine, safeReturn, sourceLine } from './model';
import { StateBadge } from './setup-link';

/** "Back to Studio" for a return path (the sidebar's names). */
function returnLabel(path: string): string {
  const hit = NAV_ITEMS.filter((n) => n.href !== '/' && (path === n.href || path.startsWith(n.href + '/'))).sort((a, b) => b.href.length - a.href.length)[0];
  return `Back to ${hit?.label ?? (path === '/' ? 'Home' : 'where you were')}`;
}

/**
 * The connection sheet (§3.2), opened by a card or by /connections#<slug>.
 * Keys typed here are never shown again: the inputs are always empty, and
 * the server only ever says "Saved, ends a1b2".
 */
export function ConnectionSheet({ slug, role, returnTo }: { slug: string; role: Role | null; returnTo?: string }) {
  const q = useQuery(connectionQuery(slug));
  const qc = useQueryClient();
  const refresh = React.useCallback(() => qc.invalidateQueries({ queryKey: connectionKeys.all }), [qc]);
  const [testing, setTesting] = React.useState(false);

  if (q.isPending) {
    return (
      <div className="flex flex-col gap-3 p-5" data-testid="sheet-loading">
        <Skeleton lines={5} />
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="p-5">
        <ErrorLine
          live
          action={
            <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
              Retry
            </Button>
          }
        >
          {q.error.message}
        </ErrorLine>
      </div>
    );
  }
  const d = q.data;
  const back = safeReturn(returnTo);
  const source = sourceLine(d.source, d.oauth?.account_hint);
  const canTest = atLeast(role, 'manager') && d.kind !== 'catalogue' && d.state !== 'not_set_up';

  const test = async () => {
    setTesting(true);
    try {
      const r = await testConnection(slug);
      if (!r.ok) toast.error(`${d.name} check failed`, { description: r.detail });
    } catch (e) {
      toast.error(`${d.name} check failed`, { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
      void refresh();
    }
  };

  return (
    <div className="flex flex-col gap-6 p-5" data-testid="connection-sheet" data-slug={d.slug} data-state={d.state}>
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <H4>{d.name}</H4>
          <StateBadge state={d.state} fake={d.fake} />
          {d.last_check?.test_mode ? <Badge tone="warn" variant="outline">Test mode</Badge> : null}
        </div>
        <Muted>{d.tagline}</Muted>
        {source ? <Muted data-testid="sheet-source">{source}</Muted> : null}
      </header>

      {d.kind === 'catalogue' ? (
        <Empty inline>
          <EmptyHeader>
            <EmptyTitle>No connector yet</EmptyTitle>
            <EmptyDescription>No connector in FounderOS yet, so there is nothing to connect.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          {d.capabilities.length ? (
            <section className="flex flex-col gap-2">
              <H4>Capabilities</H4>
              <ItemGroup divided>
                {d.capabilities.map((c) => (
                  <Item key={c.id} size="sm" data-capability={c.id}>
                    <ItemContent>
                      <ItemTitle>{c.label}</ItemTitle>
                      <ItemDescription>{c.detail}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <StateBadge state={c.state} />
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            </section>
          ) : null}

          {d.scope === 'workspace_or_install' ? <KeyForm d={d} role={role} onSaved={refresh} /> : null}
          {d.scope === 'install' ? <InstallScope d={d} role={role} onRepaired={refresh} /> : null}
          {d.kind === 'oauth' ? <OAuthPart d={d} returnTo={back} onChanged={refresh} /> : null}

          <section className="flex flex-col gap-2" data-testid="last-check">
            <H4>Last check</H4>
            {d.last_check ? (
              d.last_check.ok ? (
                <P>{lastCheckLine(d.last_check.at, d.last_check.latency_ms)}</P>
              ) : (
                <ErrorLine>{d.last_check.detail ?? 'The last check failed.'}</ErrorLine>
              )
            ) : (
              <Muted>{d.detail}</Muted>
            )}
            {d.last_check?.warnings.length ? (
              <Alert tone="warn">
                <AlertTitle>Live with warnings</AlertTitle>
                <AlertDescription>{d.last_check.warnings.join(' ')}</AlertDescription>
              </Alert>
            ) : null}
            {d.check_call ? <Muted>The check calls {d.check_call}.</Muted> : null}
            {canTest ? (
              <div>
                <Button size="sm" variant="outline" busy={testing} onClick={() => void test()}>
                  Test
                </Button>
              </div>
            ) : null}
          </section>
        </>
      )}

      {back && (d.state === 'live' || d.state === 'key_saved') ? (
        <div>
          <Button size="sm" variant="primary" render={<Link to={back} />}>
            {returnLabel(back)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Ask the server for the loss sentence (the 412), then confirm. */
function useLossDialog() {
  const [loss, setLoss] = React.useState<{ text: string; run: () => Promise<unknown> } | null>(null);
  const ask = async (first: () => Promise<unknown>, confirm: () => Promise<unknown>) => {
    try {
      await first();
    } catch (e) {
      if (isConfirmRequired(e)) {
        setLoss({ text: e.message, run: confirm });
        return;
      }
      toast.error('That failed', { description: e instanceof Error ? e.message : String(e) });
    }
  };
  const dialog = (title: string, action: string, onDone: () => void) => (
    <AlertDialog open={!!loss} onOpenChange={(o) => !o && setLoss(null)} tone="danger">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription data-testid="loss-sentence">{loss?.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <AlertDialogAction
            onAction={async () => {
              await loss?.run();
              setLoss(null);
              onDone();
            }}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { ask, dialog };
}

function KeyForm({ d, role, onSaved }: { d: Detail; role: Role | null; onSaved: () => void }) {
  const admin = atLeast(role, 'admin');
  const fields = d.fields.filter((f) => !f.managed);
  if (!admin) {
    return (
      <section className="flex flex-col gap-2" data-testid="key-form-locked">
        <H4>Keys</H4>
        <Muted>Admins save keys.</Muted>
        <ItemGroup divided>
          {fields.map((f) => (
            <Item key={f.name} size="sm">
              <ItemContent>
                <ItemTitle>{f.label}</ItemTitle>
                <ItemDescription>{fieldPlaceholder(f)}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-4" data-testid="key-form">
      <H4>Keys</H4>
      {fields.map((f) => (
        <FieldRow key={f.name} slug={d.slug} f={f} onSaved={onSaved} />
      ))}
      <Muted>Workspace keys win over the install's .env for this workspace.</Muted>
    </section>
  );
}

function FieldRow({ slug, f, onSaved }: { slug: string; f: FieldView; onSaved: () => void }) {
  const [value, setValue] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const loss = useLossDialog();
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await (f.secret ? putSecrets(slug, { [f.name]: value }) : putConfig(slug, { [f.name]: value }));
      setValue('');
      toast.success(`${f.label} saved`);
      onSaved();
      // The server checks the new key at once; the connections event refreshes
      // the sheet, and this second look covers a stream that lags.
      if (f.secret) window.setTimeout(onSaved, 1500);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const fromWorkspace = f.set && f.source === 'workspace';
  return (
    <Field data-field={f.name}>
      <FieldLabel required={f.required}>{f.label}</FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="min-w-0 flex-1"
          type={f.secret ? 'password' : 'text'}
          autoComplete="off"
          spellCheck={false}
          aria-label={f.label}
          placeholder={fieldPlaceholder(f)}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button size="sm" variant="primary" busy={saving} disabled={!value.trim()} onClick={() => void save()}>
          Save
        </Button>
        {fromWorkspace && f.secret ? (
          <Button size="sm" variant="ghost" onClick={() => void loss.ask(() => removeSecret(slug, f.name, false), () => removeSecret(slug, f.name, true))}>
            Remove
          </Button>
        ) : null}
      </div>
      <FieldDescription>
        <Kbd>{f.name}</Kbd>
        {f.set && f.source === 'install' ? ' Set by the install.' : ''}
      </FieldDescription>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {loss.dialog(`Remove the ${f.label}?`, 'Remove', onSaved)}
    </Field>
  );
}

function InstallScope({ d, role, onRepaired }: { d: Detail; role: Role | null; onRepaired: () => void }) {
  const [busy, setBusy] = React.useState(false);
  return (
    <section className="flex flex-col gap-2" data-testid="install-scope">
      <H4>Set by the install</H4>
      <div className="flex flex-wrap gap-1.5">
        {d.env.map((n) => (
          <Kbd key={n}>{n}</Kbd>
        ))}
      </div>
      <Muted>Set these in the install's .env and restart. See docs/founderos/SETUP.md, Connections.</Muted>
      {d.fields
        .filter((f) => f.managed)
        .map((f) => (
          <Muted key={f.name}>
            {f.label}: {f.set ? 'Managed by FounderOS' : 'Not made yet'}
          </Muted>
        ))}
      {d.slug === 'optimalengine' && atLeast(role, 'manager') ? (
        <div>
          <Button
            size="sm"
            variant="outline"
            busy={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await repairOE();
                toast.success('Repair queued');
                onRepaired();
              } catch (e) {
                toast.error('Repair failed', { description: e instanceof Error ? e.message : String(e) });
              } finally {
                setBusy(false);
              }
            }}
          >
            Repair the link
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function OAuthPart({ d, returnTo, onChanged }: { d: Detail; returnTo?: string; onChanged: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const loss = useLossDialog();
  const o = d.oauth;
  const mine = !!o?.connected_for_me;
  const connect = async () => {
    setBusy(true);
    try {
      const { auth_url } = await startOAuth(d.slug, returnTo);
      // The desktop app opens the system browser for new windows.
      window.open(auth_url, '_blank', 'noopener');
    } catch (e) {
      toast.error(`${d.name} sign-in failed`, { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-col gap-2" data-testid="oauth">
      <H4>Your account</H4>
      {o && !o.app_configured ? <Muted>{d.detail}</Muted> : null}
      {d.connected_members !== undefined ? (
        <Muted data-testid="connected-members">{d.connected_members === 1 ? '1 member connected' : `${d.connected_members} members connected`}</Muted>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {o?.app_configured ? (
          <Button size="sm" variant={mine ? 'outline' : 'primary'} busy={busy} onClick={() => void connect()}>
            {mine ? 'Reconnect' : 'Connect'}
          </Button>
        ) : null}
        {mine ? (
          <Button size="sm" variant="ghost" onClick={() => void loss.ask(() => disconnectOAuth(d.slug, false), () => disconnectOAuth(d.slug, true))}>
            Disconnect
          </Button>
        ) : null}
      </div>
      {loss.dialog(`Disconnect ${d.name}?`, 'Disconnect', onChanged)}
    </section>
  );
}
