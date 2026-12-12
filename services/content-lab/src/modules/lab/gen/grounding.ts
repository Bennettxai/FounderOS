/** The grounding rule (M03 §6.4 M4, GladOS 07 §7.4.1): an idea needs 2 distinct breakout posts. */

export const GROUNDING_MIN = 2;

export type GroundingPost = { postId: string; isBreakout: boolean; owned: boolean; angle: string | null; eventId: string | null; confirmed?: boolean; confidence?: string; text?: string; ratio?: number | null };

export function groundingMessage(g: number): string {
  return `Found ${g} ${g === 1 ? "breakout" : "breakouts"} on this angle. An idea needs 2 to be grounded.`;
}

/**
 * Distinct non-owned breakout posts that ground {angle, eventId}: event coverage
 * on that angle (high confidence or confirmed), plus retrieved exemplars that
 * share a content word with the query. Angle `other` drops the angle filter.
 */
export function groundingPosts(posts: readonly GroundingPost[], q: { angle: string; eventId?: string | null; query: string }): GroundingPost[] {
  const words = new Set(q.query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4));
  const out = new Map<string, GroundingPost>();
  for (const p of posts) {
    if (!p.isBreakout || p.owned) continue;
    const angleOk = q.angle === "other" || p.angle === q.angle;
    if (q.eventId && p.eventId === q.eventId && p.angle === q.angle && (p.confidence === "high" || p.confirmed)) out.set(p.postId, p);
    else if (angleOk && words.size > 0 && (p.text ?? "").toLowerCase().split(/[^a-z0-9]+/).some((w) => words.has(w))) out.set(p.postId, p);
  }
  return [...out.values()].sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0));
}

export class GroundingError extends Error {
  readonly status = 422;
  readonly code = "not_grounded";
  constructor(readonly found: number) {
    super(groundingMessage(found));
  }
}

export function requireGrounding(posts: readonly GroundingPost[], q: { angle: string; eventId?: string | null; query: string }): GroundingPost[] {
  const g = groundingPosts(posts, q);
  if (g.length < GROUNDING_MIN) throw new GroundingError(g.length);
  return g;
}
