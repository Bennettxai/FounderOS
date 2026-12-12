import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Film } from 'lucide-react';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Badge } from '@/components/ui/badge';
import { Chip } from '@/components/ui/chip';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { refsQuery, type Ref } from '../api';
import { displayStage, refKey } from '../model';

/**
 * What a card can do where it sits (§3.6): in a Studio thread it docks the
 * player, attaches chips, seeks and knows the thread; in the M05 dock or the
 * team chat there is no thread page, so Play opens Watch instead.
 */
export type CardHost = {
  threadId: string | null;
  /** Play a version inline under the card it was played from (W09-07); the card's message is the anchor. */
  dock?: (p: { edit_id: string; version: number; at_ms?: number | null; anchor?: string | null }) => void;
  /** The inline player for a message, when it is the active one (one per thread). */
  inline?: (anchor: string) => React.ReactNode;
  /** A card's message rendered: the newest one anchors players started from prose. */
  seen?: (anchor: string) => void;
  seek?: (ms: number) => void;
  attach?: (r: { ref: Ref; label: string }) => void;
  pin?: (ref: Ref) => void;
  revise?: (editId: string, version: number | null) => void;
  markPosted?: (editId: string) => void;
  /** The thread's pinned subject: a drafted rule scoped to "This edit" takes it when the card names none. */
  subject?: Ref | null;
  /** When the thread screen opened (ms): a card whose message is newer arrived live. */
  openedAt?: number;
};
export const CardHostContext = React.createContext<CardHost>({ threadId: null });
export const useCardHost = () => React.useContext(CardHostContext);

/**
 * The message a card sits in: its id, and whether it arrived while the
 * thread was open (live) rather than from history. A `play` edit card docks
 * the player only when it is live, once per message.
 */
export type CardMessage = { id: string; live: boolean };
export const CardMessageContext = React.createContext<CardMessage | null>(null);
export const useCardMessage = () => React.useContext(CardMessageContext);

/** Within this tolerance of the thread opening, a message still counts as live (the reply to the landing's first send lands before the thread screen mounts). */
export const LIVE_TOLERANCE_MS = 30_000;

/**
 * A card stores a ref plus a snapshot and renders from live data by ref
 * (§3.10): GET /studio/refs, refetched on `studio` topic events. Until the
 * live state arrives the snapshot shows; a deleted object reads gone.
 */
export function useCardRef<T>(ref: Ref | null | undefined, snapshot: T | null | undefined): { data: T | null; gone: boolean; live: boolean } {
  const key = ref ? refKey(ref) : '';
  const q = useQuery({ ...refsQuery(key ? [key] : []), enabled: !!key });
  const item = q.data?.items.find((i) => refKey(i.ref) === key);
  if (!item) return { data: (snapshot ?? null) as T | null, gone: false, live: false };
  return { data: ((item.exists ? item.snapshot : (snapshot ?? item.snapshot)) ?? null) as T | null, gone: !item.exists, live: item.exists };
}

/** The `gone` state: the snapshot greyed with "No longer exists" (§3.3). */
export function GoneBadge() {
  return (
    <Badge size="xs" variant="outline" data-testid="card-gone">
      No longer exists
    </Badge>
  );
}

export function StageChip({ edit }: { edit: { display_stage?: string | null; stage?: string | null; open_jobs?: number } }) {
  const s = displayStage(edit);
  return (
    <Badge size="xs" tone={s.tone} data-testid="stage-chip" data-stage={s.key}>
      {s.label}
    </Badge>
  );
}

/**
 * A poster, always shown; hover (long-press on touch) plays the version's
 * muted preview when one exists, else nothing (§3.10).
 */
export function Poster({ poster, preview, ratio = 9 / 16, label, className }: { poster: string | null | undefined; preview?: string | null; ratio?: number; label: string; className?: string }) {
  const img = (
    <div className={['overflow-hidden rounded-well bg-g-well', className].filter(Boolean).join(' ')}>
      <AspectRatio ratio={ratio}>
        {poster ? (
          <img src={poster} alt={label} loading="lazy" className="size-full object-cover" />
        ) : (
          <span className="flex size-full items-center justify-center text-g-muted" aria-label={label} role="img">
            <Film className="size-5" />
          </span>
        )}
      </AspectRatio>
    </div>
  );
  if (!preview) return img;
  return (
    <HoverCard>
      <HoverCardTrigger render={<div tabIndex={0} />}>{img}</HoverCardTrigger>
      <HoverCardContent className="w-48 p-1">
        <AspectRatio ratio={ratio}>
          <video src={preview} muted autoPlay loop playsInline className="size-full rounded-[8px] object-cover" aria-label={`Preview of ${label}`} />
        </AspectRatio>
      </HoverCardContent>
    </HoverCard>
  );
}

/** A ref chip; with a time it is a timestamp chip that seeks the docked player. */
export function RefChip({ label, onClick, title }: { label: string; onClick?: () => void; title?: string }) {
  return (
    <Chip size="compact" pressed={false} onPressedChange={() => onClick?.()} title={title} data-testid="ref-chip">
      {label}
    </Chip>
  );
}

/** Narrow unknown card JSON. */
export type CardJson = Record<string, unknown> & { kind: string };
export function asArray<T = Record<string, unknown>>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}
export function asRef(v: unknown): Ref | null {
  return v && typeof v === 'object' && typeof (v as Ref).kind === 'string' && typeof (v as Ref).id === 'string' ? (v as Ref) : null;
}
export function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}
