import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Small } from '@/components/ui/typography';
import { approve, refreshSections, reject, type HomePayload, type NeedsRow } from './api';
import { dollars, statusLine } from './model';
import { SAMPLE_REASON, SectionCard, useHome, useHrefNav } from './section-card';

const KIND_LABEL: Record<NeedsRow['kind'], string> = { approval: 'Approval', task: 'Task', machine: 'Computer' };
const VIEW_ALL_LABEL: Record<string, string> = { approval: 'approvals', task: 'blocked tasks', machine: 'failing computers', studio: 'in Studio' };

function detail(r: NeedsRow): string {
  const parts = [r.owner.name, r.age];
  if (r.kind === 'approval' && r.estimate_cents !== null) parts.push(`about ${dollars(r.estimate_cents)}`);
  else if (r.kind !== 'approval' && r.detail) parts.push(r.detail);
  return parts.filter(Boolean).join(' · ');
}

/** Needs you (§3.2): approvals, blocked tasks and failing machines, with inline decisions (§3.4). */
export function NeedsYouCard({ section }: { section: HomePayload['sections']['needs_you'] | undefined }) {
  const qc = useQueryClient();
  const { sample, onSelect } = useHome();
  const nav = useHrefNav();
  const [rejecting, setRejecting] = React.useState<NeedsRow | null>(null);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const inflight = React.useRef(new Set<string>());
  const d = section?.data;

  const decide = async (r: NeedsRow, how: 'approve' | 'reject', why = '') => {
    // Runs once: a second click while the first is in flight does nothing,
    // and the request carries one Idempotency-Key per approval.
    if (inflight.current.has(r.id)) return;
    inflight.current.add(r.id);
    setBusy(r.id);
    try {
      if (how === 'approve') await approve(r.id);
      else await reject(r.id, why);
      toast({ title: how === 'approve' ? 'Approved' : 'Rejected', description: r.title, tone: how === 'approve' ? 'ok' : 'neutral' });
      setRejecting(null);
      setReason('');
    } catch (err) {
      toast({ title: how === 'approve' ? 'Could not approve' : 'Could not reject', description: err instanceof Error ? err.message : String(err), tone: 'err' });
    } finally {
      inflight.current.delete(r.id);
      setBusy(null);
      void refreshSections(qc, false, ['needs_you', 'done_today'], statusLine).catch(() => undefined);
    }
  };

  return (
    <SectionCard name="needs_you" title="Needs you" section={section} description={d && d.total ? `${d.total} waiting` : undefined}>
      {d && d.rows.length ? (
        <>
          <ItemGroup divided data-testid="needs-you-rows">
            {d.rows.map((r) => (
              <Item key={`${r.kind}:${r.id}`} size="sm" className="flex-wrap" data-row={r.id} data-kind={r.kind} data-priority={r.priority} onFocus={() => onSelect(r.id)}>
                <ItemContent className="min-w-[55%]">
                  <ItemTitle className="flex flex-wrap items-center gap-1.5">
                    {r.title}
                    <Badge size="xs" variant="outline">
                      {KIND_LABEL[r.kind]}
                    </Badge>
                    {r.priority === 'high' ? (
                      <Badge size="xs" tone="warn">
                        High
                      </Badge>
                    ) : null}
                  </ItemTitle>
                  <ItemDescription>{detail(r)}</ItemDescription>
                </ItemContent>
                <ItemActions className="ms-auto">
                  {r.actions.includes('reject') ? (
                    <Button size="sm" variant="ghost" disabled={sample || busy === r.id} disabledReason={sample ? SAMPLE_REASON : undefined} onClick={() => setRejecting(r)}>
                      Reject <span className="sr-only">{r.title}</span>
                    </Button>
                  ) : null}
                  {r.actions.includes('approve') ? (
                    <Button size="sm" variant="primary" busy={busy === r.id} disabled={sample} disabledReason={sample ? SAMPLE_REASON : undefined} onClick={() => void decide(r, 'approve')}>
                      Approve <span className="sr-only">{r.title}</span>
                    </Button>
                  ) : null}
                  {!r.actions.length && r.href ? (
                    <Button size="sm" variant="outline" render={<a href={r.href} onClick={nav(r.href)} />} nativeButton={false}>
                      Open <span className="sr-only">{r.title}</span>
                    </Button>
                  ) : null}
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
          {d.view_all.length ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {d.view_all.map((v) => (
                <a key={v.kind} href={v.href} onClick={nav(v.href)} className="text-cap text-g-accent-ink no-underline outline-none hover:underline focus-visible:glass-focus" data-view-all={v.kind}>
                  View all {v.total} {VIEW_ALL_LABEL[v.kind] ?? v.kind}
                </a>
              ))}
            </div>
          ) : d.total > d.rows.length ? (
            <Small>{d.total - d.rows.length} more waiting</Small>
          ) : null}
        </>
      ) : (
        <Empty inline>
          <EmptyHeader>
            <EmptyDescription>Nothing waiting on you.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <Dialog open={rejecting != null} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Reject {rejecting?.title}</DialogTitle>
            <DialogDescription>Say why. Whoever asked sees your reason.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Textarea aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why not?" maxLength={2000} />
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={!reason.trim()}
              disabledReason="Give a reason"
              busy={busy === rejecting?.id}
              onClick={() => rejecting && void decide(rejecting, 'reject', reason.trim())}
            >
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}
