import * as React from 'react';
import { Muted } from '@/components/ui/typography';
import { registerApprovalRenderer, registerToolRenderer, type ToolRendererProps } from '@/modules/agents/public';
import { STUDIO_PROPOSALS, StudioApproval } from './approval';
import { CompareCard, EditCard, EditListCard, FilesCard, NotesCard } from './edit-cards';
import { PhotosCard, ShotsCard } from './footage-cards';
import { IdeaCard, IdeaListCard } from './idea-cards';
import { NotConfiguredCard, PickCard, Receipt, RuleDraftCard, type ReceiptPart } from './misc-cards';
import { BriefCard, QuestionCard, RunCard, RunsCard } from './run-cards';
import { CardHostContext, CardMessageContext, LIVE_TOLERANCE_MS, useCardHost, type CardHost, type CardJson } from './shared';

export { CardHostContext, type CardHost } from './shared';
export { BriefLines, RunView } from './run-cards';
export { Receipt } from './misc-cards';
export { STUDIO_PROPOSALS, StudioApproval } from './approval';

/** Every card kind (§3.10) to its component. */
export const CARD_KINDS = {
  edit: EditCard,
  edit_list: EditListCard,
  compare: CompareCard,
  files: FilesCard,
  notes: NotesCard,
  shots: ShotsCard,
  photos: PhotosCard,
  run: RunCard,
  runs: RunsCard,
  question: QuestionCard,
  brief: BriefCard,
  pick: PickCard,
  rule_draft: RuleDraftCard,
  not_configured: NotConfiguredCard,
  idea: IdeaCard,
  idea_list: IdeaListCard,
} as const;
export type CardKind = keyof typeof CARD_KINDS;

/** One card by kind; an unknown kind shows its summary (never a blank). */
export function StudioCard({ card, summary }: { card: CardJson; summary?: string }) {
  const C = CARD_KINDS[card.kind as CardKind];
  return (
    <div data-testid="studio-card" data-kind={card.kind}>
      {C ? <C card={card} /> : <Muted>{summary}</Muted>}
    </div>
  );
}

/** Every Studio tool (§7.4); M02 calls registerToolRenderer once per tool (R4). */
export const STUDIO_TOOLS = [
  'studio_needs_you',
  'studio_search_edits',
  'studio_get_edit',
  'studio_list_files',
  'studio_list_notes',
  'studio_compare_versions',
  'studio_list_runs',
  'studio_list_rules',
  'studio_list_styles',
  'studio_search_footage',
  'studio_get_shot',
  'studio_search_photos',
  'studio_footage_status',
  'studio_draft_rule',
  'studio_add_note',
  'studio_resolve_note',
  'studio_reopen_note',
  'studio_mark_posted',
  'studio_mark_seen',
  'studio_request_revision',
  'studio_approve',
  'studio_start_edit',
  'studio_answer_run',
  'studio_save_rule',
  'studio_cancel_request',
  'studio_assign_footage',
  'studio_search_ideas',
  'studio_capture_idea',
] as const;

type Part = Record<string, unknown> & { type?: string };

/** The card a message carries: on its tool part (`card`), or a later tool part of a system or receipt message. */
export function cardOf(part: Part | null | undefined, parts: Part[]): CardJson | null {
  const own = part && typeof part.card === 'object' && part.card ? (part.card as CardJson) : null;
  if (own) return own;
  const p = parts.find((x) => x.type === 'tool' && x.card && typeof x.card === 'object');
  return p ? (p.card as CardJson) : null;
}

export function receiptOf(parts: Part[]): ReceiptPart | null {
  return (parts.find((p) => p.type === 'receipt') as ReceiptPart | undefined) ?? null;
}

/**
 * The renderer for every studio_* tool: a system notice's line ("Austin reel
 * v2 is ready to review"), a receipt (with Undo while undo_until is ahead)
 * when the message carries one, then the card by kind. System notices carry
 * a `tool` part named after the card's source tool, so the same renderer
 * draws both (§3.10).
 */
export function StudioToolRenderer({ part, message }: ToolRendererProps) {
  const host = useCardHost();
  const parts = (message.parts ?? []) as Part[];
  const card = cardOf(part as unknown as Part, parts);
  const receipt = receiptOf(parts);
  const at = Date.parse(message.created_at);
  const live = host.openedAt != null && Number.isFinite(at) && at >= host.openedAt - LIVE_TOLERANCE_MS;
  const msg = React.useMemo(() => ({ id: message.id, live }), [message.id, live]);
  // Cards play under themselves (W09-07): their dock carries this message as the anchor.
  const anchored = React.useMemo<CardHost>(() => (host.dock ? { ...host, dock: (p) => host.dock?.({ ...p, anchor: message.id }) } : host), [host, message.id]);
  const seen = host.seen;
  React.useEffect(() => {
    if (card) seen?.(message.id);
  }, [card, message.id, seen]);
  return (
    <CardMessageContext.Provider value={msg}>
      <CardHostContext.Provider value={anchored}>
        <div className="flex flex-col gap-2" data-testid="studio-tool" data-tool={part.tool} data-message={message.id}>
          {message.role === 'system' && card && message.content ? <Muted data-testid="studio-notice">{message.content}</Muted> : null}
          {receipt ? <Receipt part={receipt} fallback={message.content} /> : null}
          {card ? <StudioCard card={card} summary={part.summary} /> : !receipt ? <Muted>{part.summary || message.content}</Muted> : null}
          {host.inline?.(message.id)}
        </div>
      </CardHostContext.Provider>
    </CardMessageContext.Provider>
  );
}

let registered = false;
/** Register once (idempotent: the frame and the dock may both import it): every tool's card and every proposal kind's approval card. */
export function registerStudioRenderers() {
  if (registered) return;
  registered = true;
  for (const t of STUDIO_TOOLS) registerToolRenderer(t, StudioToolRenderer);
  for (const k of STUDIO_PROPOSALS) registerApprovalRenderer(k, StudioApproval);
}
