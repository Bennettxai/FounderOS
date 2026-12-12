import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Clock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { usePhone } from '@/app/frame/phone/use-phone';
import { agentsQuery } from '@/modules/agents/api';
import { membersQuery } from '@/modules/settings/api';
import { newIdempotencyKey } from '@/pwa/outbox';
import { useOnline } from '@/pwa/runtime';
import { approvalKeys, approvalQuery, approvalsQuery, costLine, decide, orderApprovals, type Approval } from './api';

/**
 * Approvals (W14-07, W14-08; spec/v2/workstreams/W14-mobile.md §4.3).
 * On a phone, the list fills the screen and an approval opens full screen;
 * at desktop width, the list sits beside the detail. Decisions are live only:
 * offline, or when the approval's data is older than the last poll, both
 * buttons are disabled and nothing is queued.
 */

export const POLL_MS = 30_000;
export const LIVE_ONLY_LINE = 'Decisions need a live connection.';

function time(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function when(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay ? time(iso) : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time(iso)}`;
}

/** People and agents by id, for "who asked" and "Approved by". */
function useNames(): (kind: string, id: string | null | undefined) => string | null {
  const members = useQuery({ ...membersQuery, staleTime: 5 * 60_000 });
  const agents = useQuery({ ...agentsQuery, staleTime: 5 * 60_000 });
  return React.useCallback(
    (kind, id) => {
      if (!id) return null;
      if (kind === 'agent') return agents.data?.find((a) => a.id === id)?.name ?? null;
      if (kind === 'user') {
        const m = members.data?.find((x) => x.user_id === id);
        return m?.name || m?.email || null;
      }
      return null;
    },
    [members.data, agents.data],
  );
}

function askedBy(a: Approval, name: ReturnType<typeof useNames>): string {
  const who = name(a.requested_by.kind, a.requested_by.id ?? null);
  if (who) return a.requested_by.kind === 'agent' ? `${who} (agent)` : who;
  if (a.requested_by.kind === 'agent') return 'An agent';
  if (a.requested_by.kind === 'system') return 'FounderOS';
  if (a.requested_by.kind === 'machine') return 'A machine';
  return 'Someone in this workspace';
}

const VERB: Record<string, string> = { approved: 'Approved', rejected: 'Rejected', expired: 'Expired', cancelled: 'Withdrawn' };

export function settledLine(a: Approval, name: ReturnType<typeof useNames>): string {
  const verb = VERB[a.status] ?? a.status;
  const at = a.decided_at ? ` at ${time(a.decided_at)}` : a.status === 'expired' ? ` at ${time(a.expires_at)}` : '';
  if (a.status === 'expired') return `Expired${at}`;
  const by = name('user', a.decided_by) ?? (a.decided_by ? 'someone' : null);
  return by ? `${verb} by ${by}${at}` : `${verb}${at}`;
}

export function ApprovalsScreen({ selectedId }: { selectedId?: string }) {
  const phone = usePhone();
  if (phone) return selectedId ? <ApprovalDetail id={selectedId} phone /> : <ApprovalList phone />;
  return (
    <Page className="max-w-[1200px]">
      <PageHeader title="Approvals" caption="What agents and people are waiting on you to decide." />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        <ApprovalList selectedId={selectedId} />
        {selectedId ? (
          <ApprovalDetail id={selectedId} />
        ) : (
          <Card>
            <CardContent className="py-10 text-center text-body text-g-muted">Choose an approval to see it here.</CardContent>
          </Card>
        )}
      </div>
    </Page>
  );
}

export function ApprovalList({ phone, selectedId }: { phone?: boolean; selectedId?: string }) {
  const q = useQuery(approvalsQuery);
  const name = useNames();
  const online = useOnline();
  const { pending, decided } = orderApprovals(q.data ?? []);
  const body = (
    <div className="flex flex-col gap-5" data-testid="approvals-list">
      {!online && q.data ? (
        <p className="m-0 text-cap text-g-muted" data-testid="approvals-last-updated">
          Last updated {time(new Date(q.dataUpdatedAt).toISOString())}
        </p>
      ) : null}
      <Section title="Waiting for you" count={q.data ? pending.length : null}>
        {q.isPending ? (
          <Skeleton className="h-20 w-full" />
        ) : q.error && !q.data ? (
          <p className="m-0 text-body text-g-err">{q.error.message}</p>
        ) : pending.length ? (
          pending.map((a) => <Row key={a.id} a={a} who={askedBy(a, name)} selected={a.id === selectedId} />)
        ) : (
          <p className="m-0 py-3 text-body text-g-muted" data-testid="approvals-none">
            Nothing is waiting for you.
          </p>
        )}
      </Section>
      <Section title="Decided today" count={q.data ? decided.length : null}>
        {q.data && decided.length ? (
          decided.map((a) => <Row key={a.id} a={a} who={settledLine(a, name)} selected={a.id === selectedId} />)
        ) : (
          <p className="m-0 py-3 text-body text-g-muted">{q.data ? 'Nothing decided yet today.' : '—'}</p>
        )}
      </Section>
    </div>
  );
  if (!phone) return body;
  return <Page data-testid="approvals-page">{body}</Page>;
}

function Section({ title, count, children }: { title: string; count: number | null; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h2 className="m-0 flex items-center gap-2 text-cap font-medium text-g-muted">
        {title}
        <span className="text-g-dim">{count ?? '—'}</span>
      </h2>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

function Row({ a, who, selected }: { a: Approval; who: string; selected?: boolean }) {
  return (
    <Link
      to="/approvals/$approvalId"
      params={{ approvalId: a.id }}
      className="glass-convex flex min-h-16 flex-col gap-1 rounded-card bg-g-card px-4 py-3 text-start outline-none focus-visible:glass-focus data-[selected]:shadow-[inset_0_0_0_1px_var(--g-ring)]"
      data-selected={selected ? '' : undefined}
      data-testid="approval-row"
      data-status={a.status}
    >
      <span className="line-clamp-2 text-body text-g-ink">{a.summary}</span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-cap text-g-muted">
        <span>{who}</span>
        <span data-testid="approval-row-cost">{costLine(a.estimate_cents)}</span>
        {a.status === 'pending' ? (
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3" /> Expires {when(a.expires_at)}
          </span>
        ) : null}
      </span>
    </Link>
  );
}

export function ApprovalDetail({ id, phone }: { id: string; phone?: boolean }) {
  const qc = useQueryClient();
  const online = useOnline();
  const name = useNames();
  const fromList = qc.getQueryData<Approval[]>(approvalKeys.list)?.find((a) => a.id === id);
  const q = useQuery({ ...approvalQuery(id), initialData: fromList, initialDataUpdatedAt: () => qc.getQueryState(approvalKeys.list)?.dataUpdatedAt, refetchInterval: POLL_MS });
  // One key per decision, made when the screen opens: a double tap or a retry replays the first answer.
  const [keys] = React.useState(() => ({ approve: newIdempotencyKey(), reject: newIdempotencyKey() }));
  const [rejecting, setRejecting] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState<null | 'approve' | 'reject'>(null);
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);

  const a = q.data;
  const stale = !q.dataUpdatedAt || now - q.dataUpdatedAt > POLL_MS * 2 || (q.isError && !q.isFetching);
  const live = online && !stale;

  const run = async (decision: 'approve' | 'reject') => {
    if (!a || !live || busy) return;
    if (decision === 'reject' && a.reason_required && !reason.trim()) return;
    setBusy(decision);
    try {
      const out = await decide(a.id, decision, keys[decision], reason.trim() || undefined);
      qc.setQueryData(approvalKeys.one(a.id), out);
      void qc.invalidateQueries({ queryKey: approvalKeys.all });
      void qc.invalidateQueries({ queryKey: ['home'] });
      toast.success(decision === 'approve' ? 'Approved' : 'Rejected');
    } catch (err) {
      toast.error(decision === 'approve' ? "Couldn't approve" : "Couldn't reject", { description: err instanceof Error ? err.message : String(err) });
      void q.refetch();
    } finally {
      setBusy(null);
    }
  };

  const shell = (children: React.ReactNode) => (phone ? <Page data-testid="approval-page">{children}</Page> : <Card data-testid="approval-page">{<CardContent className="flex flex-col gap-5 py-5">{children}</CardContent>}</Card>);

  if (!a) {
    if (q.isPending) return shell(<Skeleton className="h-40 w-full" />);
    return shell(<p className="m-0 text-body text-g-muted">{q.error?.message ?? 'This approval was not found.'}</p>);
  }

  const touches = [a.kind, a.subject_kind ? `${a.subject_kind}${a.subject_id ? ` ${a.subject_id.slice(0, 8)}` : ''}` : null].filter(Boolean).join(' · ');

  return shell(
    <div className="flex flex-col gap-5" data-testid="approval-detail" data-status={a.status}>
      <div className="flex flex-col gap-2">
        <h2 className="m-0 text-[20px] font-light leading-snug text-g-ink" data-testid="approval-summary">
          {a.summary}
        </h2>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
          <dt className="text-g-muted">Asked by</dt>
          <dd className="m-0 text-g-ink" data-testid="approval-asked-by">
            {askedBy(a, name)}
          </dd>
          <dt className="text-g-muted">Touches</dt>
          <dd className="m-0 break-words text-g-ink">{touches}</dd>
          <dt className="text-g-muted">Cost</dt>
          <dd className="m-0 text-g-ink" data-testid="approval-cost">
            {costLine(a.estimate_cents)}
          </dd>
          <dt className="text-g-muted">{a.status === 'pending' ? 'Expires' : 'Expired'}</dt>
          <dd className="m-0 text-g-ink">{when(a.expires_at)}</dd>
        </dl>
        {a.statement ? <p className="m-0 rounded-input bg-g-card-2 px-3 py-2 text-body text-g-ink">{a.statement}</p> : null}
        {a.href ? (
          <Button variant="outline" size="sm" className="min-h-11 self-start" render={<a href={a.href} />}>
            Open what it's about
          </Button>
        ) : null}
      </div>

      {a.status !== 'pending' ? (
        <p className="m-0 flex items-center gap-2 text-body text-g-ink" data-testid="approval-settled">
          <Badge tone={a.status === 'approved' ? 'ok' : a.status === 'rejected' ? 'err' : 'neutral'}>{VERB[a.status] ?? a.status}</Badge>
          {settledLine(a, name)}
        </p>
      ) : !a.can_decide ? (
        <p className="m-0 text-body text-g-muted" data-testid="approval-cant-decide">
          This needs someone with a higher role to decide.
        </p>
      ) : (
        <div className={phone ? 'sticky bottom-0 -mx-4 flex flex-col gap-3 bg-[var(--g-bg)] px-4 pb-[calc(env(safe-area-inset-bottom)+12px)] pt-3' : 'flex flex-col gap-3'} data-testid="approval-actions">
          {!live ? (
            <p className="m-0 text-cap text-g-warn" data-testid="approval-live-only">
              {LIVE_ONLY_LINE}
            </p>
          ) : null}
          {rejecting ? (
            <Field>
              <FieldLabel required={a.reason_required}>Reason{a.reason_required ? '' : ' (optional)'}</FieldLabel>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} minRows={2} maxRows={6} maxLength={2000} data-testid="approval-reason" />
            </Field>
          ) : null}
          <div className={phone ? 'flex flex-col-reverse gap-3' : 'grid grid-cols-2 gap-3'}>
            {rejecting ? (
              <>
                <Button variant="outline" className="min-h-12 text-body" onClick={() => setRejecting(false)} disabled={!!busy}>
                  Back
                </Button>
                <Button
                  variant="destructive"
                  className="min-h-12 text-body"
                  onClick={() => void run('reject')}
                  disabled={!live || !!busy || (a.reason_required && !reason.trim())}
                  data-testid="approval-reject-confirm"
                >
                  Reject
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" className="min-h-12 text-body" onClick={() => setRejecting(true)} disabled={!live || !!busy} data-testid="approval-reject">
                  Reject
                </Button>
                <Button variant="primary" className="min-h-12 text-body" onClick={() => void run('approve')} disabled={!live || !!busy} data-testid="approval-approve">
                  Approve
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>,
  );
}
