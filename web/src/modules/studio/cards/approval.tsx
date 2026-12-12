import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ui/code-block';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Confirmation, type ConfirmationStatus } from '@/components/ui/confirmation';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Muted } from '@/components/ui/typography';
import { formatMoney } from '@/lib/format';
import type { ApprovalRendererProps } from '@/modules/agents/public';
import { refsQuery, type Ref } from '../api';
import { clock, refKey } from '../model';
import { asArray, str } from './shared';

/** Every Studio proposal kind (`studio.<tool>` for the T2 tools, §7.4); each gets Studio's renderer. */
export const STUDIO_PROPOSALS = [
  'studio.request_revision',
  'studio.approve',
  'studio.start_edit',
  'studio.answer_run',
  'studio.save_rule',
  'studio.cancel_request',
  'studio.assign_footage',
] as const;

/** A shot pinned in the proposal payload (Go's proposalDetail): its clip, time in and out, and placement. */
type PinnedShot = { shot_id: string; clip_id?: string; filename?: string; t_in_ms?: number; t_out_ms?: number; at_ms?: number | null };
type Payload = {
  tool?: string;
  args?: Record<string, unknown>;
  summary_detail?: string;
  effects?: string[];
  targets?: Ref[];
  shots?: PinnedShot[];
  style?: { id: string; name: string } | null;
  cost?: { cents?: number | null; statement?: string | null } | null;
};

/** Cents as dollars with the cents shown ("$0.40"; formatMoney alone rounds to whole dollars). */
const money = (cents: number) => formatMoney(cents / 100, 'USD', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function statusOf(s: string): ConfirmationStatus {
  if (s === 'approved' || s === 'executed') return 'approved';
  if (s === 'rejected') return 'denied';
  if (s === 'expired' || s === 'cancelled') return 'expired';
  return 'pending';
}

/** "C0007.MP4 0:03 to 0:09 · at 0:14" (the placement only when the ask gives one). */
export function shotLine(s: PinnedShot): string {
  const span = s.t_in_ms != null && s.t_out_ms != null ? ` ${clock(s.t_in_ms)} to ${clock(s.t_out_ms)}` : '';
  return `${s.filename ?? `Shot ${s.shot_id}`}${span}${s.at_ms != null ? ` · at ${clock(s.at_ms)}` : ''}`;
}

/**
 * Studio's approval card (§7.3): the summary and effects, each target (a
 * batch lists them all) by live name, each shot with its clip, time in and
 * out and placement, the style the call names, the cost line only when it
 * is known, and the exact args one tap away. Confirm and Reject are M05's:
 * Confirm runs the call once, Reject opens M05's reason dialog.
 */
export function StudioApproval({ card, onApprove, onReject }: ApprovalRendererProps) {
  const p = (card.payload ?? {}) as Payload;
  const title = str(p.summary_detail) || card.summary;
  const effects = asArray<string>(p.effects);
  const targets = asArray<Ref>(p.targets);
  const shots = asArray<PinnedShot>(p.shots);
  const cents = p.cost?.cents ?? card.estimate_cents ?? null;
  const costText = str(p.cost?.statement) || (cents != null ? `About ${money(cents)}` : '');
  const names = useQuery({ ...refsQuery(targets.map(refKey)), enabled: targets.length > 0 });
  const nameOf = (r: Ref) => {
    const snap = names.data?.items.find((i) => refKey(i.ref) === refKey(r))?.snapshot as { name?: string } | null | undefined;
    return `${snap?.name ?? r.id}${r.version != null ? ` v${r.version}` : ''}`;
  };
  const status = statusOf(card.status);
  const styleLine = p.style ? (p.tool === 'studio_request_revision' ? `Changes the style to ${p.style.name}` : `Style: ${p.style.name}`) : null;
  return (
    <div className="flex max-w-xl flex-col gap-2" data-testid="studio-approval" data-kind={card.kind} data-status={card.status}>
      <Confirmation
        title={title}
        cost={cents != null ? money(cents) : null}
        status={status}
        description={card.statement && card.statement !== costText ? card.statement : undefined}
        approveLabel="Confirm"
        denyLabel="Reject"
        outcome={{
          approved: 'Confirmed: it runs once. The receipt follows.',
          denied: card.reason ? `Rejected: ${card.reason}` : 'Rejected',
          expired: card.status === 'cancelled' && card.reason === 'stale' ? 'Stale: this proposal is over 30 minutes old. Ask again.' : 'Expired: nothing was done',
        }}
        onApprove={onApprove}
        onDeny={onReject}
      />
      <ItemGroup>
        {effects.length ? (
          <Item size="sm" data-testid="approval-effects">
            <ItemContent>
              <ItemTitle>What it does</ItemTitle>
              {effects.map((e) => (
                <ItemDescription key={e}>{e}</ItemDescription>
              ))}
            </ItemContent>
          </Item>
        ) : null}
        {targets.length ? (
          <Item size="sm">
            <ItemContent>
              <ItemTitle>{targets.length > 1 ? `${targets.length} videos` : 'Video'}</ItemTitle>
              <span className="flex flex-wrap gap-1" data-testid="approval-targets">
                {targets.map((t) => (
                  <Badge key={refKey(t)} size="xs" variant="outline" data-testid="approval-target" data-ref={refKey(t)}>
                    {nameOf(t)}
                  </Badge>
                ))}
              </span>
            </ItemContent>
          </Item>
        ) : null}
        {shots.length ? (
          <Item size="sm">
            <ItemContent>
              <ItemTitle>{shots.length > 1 ? `${shots.length} shots` : 'Shot'}</ItemTitle>
              {shots.map((s) => (
                <ItemDescription key={s.shot_id} data-testid="approval-shot" data-shot={s.shot_id}>
                  {shotLine(s)}
                </ItemDescription>
              ))}
            </ItemContent>
          </Item>
        ) : null}
        {styleLine ? (
          <Item size="sm" data-testid="approval-style">
            <ItemContent>
              <ItemTitle>Style</ItemTitle>
              <ItemDescription>{styleLine}</ItemDescription>
            </ItemContent>
          </Item>
        ) : null}
        {costText ? (
          <Item size="sm" data-testid="approval-cost">
            <ItemContent>
              <ItemTitle>Cost</ItemTitle>
              <ItemDescription>{costText}</ItemDescription>
            </ItemContent>
          </Item>
        ) : null}
      </ItemGroup>
      {p.args ? (
        <Collapsible>
          <CollapsibleTrigger render={<Button size="sm" variant="ghost" className="self-start" data-testid="approval-args-toggle" />}>
            <ChevronDown /> Exact args
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CodeBlock code={JSON.stringify(p.args, null, 2)} language="json" wrap className="mt-1" />
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <Muted>No args.</Muted>
      )}
    </div>
  );
}
