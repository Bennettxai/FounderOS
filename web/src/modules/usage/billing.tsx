import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
import { Card } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { KeyValue } from '@/components/ui/item';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, Small } from '@/components/ui/typography';
import { checkout, checkoutConfirm, newKey, openPortal, usageKeys, type CheckoutConfirm } from './api';
import { fmtCents, readAgo } from './format';
import { NotSetUp, ViewStates } from './frame';
import { setupHrefFor } from '@/modules/connections/public';
import { atLeast, useBilling, useInvoices, useMyRole, useNow, viewState } from './hooks';

const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'err' | 'neutral' }> = {
  none: { label: 'No plan', tone: 'neutral' },
  trialing: { label: 'Trialing', tone: 'ok' },
  active: { label: 'Active', tone: 'ok' },
  past_due: { label: 'Past due', tone: 'err' },
  canceled: { label: 'Canceled', tone: 'neutral' },
  unpaid: { label: 'Unpaid', tone: 'err' },
  incomplete: { label: 'Incomplete', tone: 'warn' },
};

function money(amount: number | null | undefined, currency: string | null | undefined): string {
  if (amount === null || amount === undefined) return 'Not set';
  return (currency ?? 'usd').toLowerCase() === 'usd' ? fmtCents(amount) : `${(amount / 100).toFixed(2)} ${(currency ?? '').toUpperCase()}`;
}

/** Open a Stripe page in the system browser (Electron routes window.open there). */
function openOutside(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** /usage/billing (§3.6): admin reads, owner acts. */
export function BillingScreen({ sample }: { sample?: boolean }) {
  const qc = useQueryClient();
  const role = useMyRole();
  const canRead = role === null || atLeast(role, 'admin');
  const owner = atLeast(role, 'owner') && !sample;
  const q = useBilling(sample, canRead);
  const inv = useInvoices(sample, canRead && q.data?.state !== 'not_set_up' && q.isSuccess);
  const now = useNow();
  const [plan, setPlan] = useState<'pro' | 'growth' | 'business'>('pro');
  const [pending, setPending] = useState<CheckoutConfirm | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!canRead) return <Muted data-testid="billing-role">Admins and owners see billing.</Muted>;
  const state = viewState(q);
  const b = q.data;
  if (state !== 'ready' || !b) return <ViewStates state={state} error={q.error} onRetry={() => void q.refetch()} />;
  if (b.state === 'not_set_up') {
    // W04 (W11 §6 row 11): the plan and invoice cards keep their places, each Not configured.
    const setup = setupHrefFor('stripe');
    return (
      <div className="flex flex-col gap-4" data-depends="stripe" data-testid="usage-billing">
        <NotSetUp slug="stripe" what="Billing needs Stripe (STRIPE_SECRET_KEY)." />
        <Card data-testid="billing-plan" data-region="usage.billing.plan">
          <Small>FounderOS plan</Small>
          <Empty kind="unconfigured" inline setupHref={setup} setupHint="The plan, its renewal and Choose a plan show once Stripe is set up.">
            <EmptyHeader>
              <EmptyTitle>No plan read</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </Card>
        <Card data-testid="billing-invoices" data-region="usage.billing.invoices">
          <Small>Invoices</Small>
          <Empty kind="unconfigured" inline setupHref={setup} setupHint="Invoices come from Stripe.">
            <EmptyHeader>
              <EmptyTitle>No invoices read</EmptyTitle>
            </EmptyHeader>
          </Empty>
        </Card>
      </div>
    );
  }
  const st = STATUS[b.status] ?? STATUS.none;
  const synced = readAgo(b.synced_at, now);
  const portal = async () => {
    setErr(null);
    try {
      openOutside((await openPortal()).url);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Opening billing failed.');
    }
  };
  const choose = async (token?: string) => {
    setBusy(true);
    setErr(null);
    try {
      const r = await checkout(plan, token, newKey());
      setPending(null);
      await qc.invalidateQueries({ queryKey: usageKeys.billing });
      openOutside(r.url);
    } catch (e) {
      const d = checkoutConfirm(e);
      if (d) setPending(d);
      else setErr(e instanceof Error ? e.message : 'Checkout failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4" data-testid="usage-billing" data-depends="stripe">
      {b.status === 'past_due' ? (
        <Alert tone="err" data-testid="billing-past-due">
          <AlertTitle>The last payment failed</AlertTitle>
          <AlertDescription>Stripe couldn't take the payment. Update the card to keep the plan.</AlertDescription>
          {owner ? (
            <AlertAction>
              <Button size="sm" onClick={() => void portal()}>
                Manage billing
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}
      {b.state === 'error' ? <ErrorLine align="start">Stripe didn't answer: {b.sync_error ?? 'no reason given'}</ErrorLine> : null}
      <Card data-testid="billing-plan" data-region="usage.billing.plan">
        <div className="flex flex-wrap items-center gap-2">
          <Small>FounderOS plan</Small>
          <Badge tone={st.tone} variant={st.tone === 'neutral' ? 'outline' : 'default'}>
            {st.label}
          </Badge>
          {b.test_mode ? (
            <Badge variant="outline" data-testid="billing-test-mode">
              Test mode
            </Badge>
          ) : null}
          {b.state === 'fake' ? (
            <Badge tone="warn" variant="outline">
              Fake
            </Badge>
          ) : null}
          {synced ? <Muted>Read from Stripe {synced} ago</Muted> : null}
        </div>
        <KeyValue
          items={[
            { label: 'Plan', value: b.plan ? (b.price?.label ?? b.plan) : 'None' },
            { label: 'Price', value: b.price ? `${money(b.price.amount, b.price.currency)} a ${b.price.interval ?? 'month'}` : 'None' },
            { label: b.cancel_at_period_end ? 'Ends on' : 'Renews on', value: b.current_period_end ? new Date(b.current_period_end).toLocaleDateString() : 'Not set' },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          {b.has_customer ? (
            <Button variant="outline" disabled={!owner} title={owner ? undefined : 'The owner manages billing.'} onClick={() => void portal()} data-testid="billing-portal">
              <ExternalLink /> Manage billing
            </Button>
          ) : null}
          {b.status === 'none' || b.status === 'canceled' ? (
            <>
              <ToggleGroup aria-label="Plan" value={[plan]} onValueChange={(v: unknown[]) => v[0] && setPlan(v[0] as typeof plan)}>
                {b.plans.map((p) => (
                  <ToggleGroupItem key={p.plan} value={p.plan}>
                    {p.label} {p.amount !== null ? money(p.amount, p.currency) : ''}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <Button disabled={!owner || busy} title={owner ? undefined : 'The owner chooses the plan.'} onClick={() => void choose()} data-testid="billing-choose">
                Choose a plan
              </Button>
            </>
          ) : null}
        </div>
        {err ? <ErrorLine live>{err}</ErrorLine> : null}
      </Card>
      <Card data-testid="billing-invoices" data-region="usage.billing.invoices">
        <Small>Invoices</Small>
        {inv.isLoading ? (
          <ViewStates state="loading" />
        ) : inv.isError ? (
          <ViewStates state="error" error={inv.error} onRetry={() => void inv.refetch()} />
        ) : (inv.data?.items.length ?? 0) === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No invoices yet</EmptyTitle>
              <EmptyDescription>Stripe's invoices show here after the first payment.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Number</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Open</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inv.data!.items.map((i) => (
                <TableRow key={i.id} data-testid="billing-invoice">
                  <TableCell>{i.number ?? i.id}</TableCell>
                  <TableCell>{i.created_at ? new Date(i.created_at).toLocaleDateString() : 'Not given'}</TableCell>
                  <TableCell>{money(i.amount_due, i.currency)}</TableCell>
                  <TableCell>
                    <Badge size="xs" tone={i.status === 'paid' ? 'ok' : i.status === 'open' ? 'warn' : 'neutral'} variant={i.status === 'paid' ? 'default' : 'outline'}>
                      {i.status ?? 'Unknown'}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {i.hosted_invoice_url ? (
                      <Button size="sm" variant="ghost" onClick={() => openOutside(i.hosted_invoice_url!)}>
                        Open
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <AlertDialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
        <AlertDialogContent data-testid="billing-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.title}</AlertDialogTitle>
            <AlertDialogDescription render={<div className="flex flex-col gap-2" />}>
              {pending?.lines.map((l) => (
                <span key={l}>{l}</span>
              ))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction onAction={() => choose(pending?.confirm_token)}>{pending?.confirm_label ?? 'Continue'}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
