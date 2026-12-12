/** Automatic outside-push flag: a step jump after day 2 (04 §3.10). */

export const EXO_REASONS = ["collab", "newsletter", "paid_boost", "big_account_share", "other"] as const;
export type ExoReason = (typeof EXO_REASONS)[number];
export const EXO_MIN_START_H = 48;

/**
 * For consecutive intervals both starting at 48 h or later: flag when
 * rate_i >= 3 x rate_(i-1), the jump is at least +20 % of the basis at the
 * interval start, and at least +500.
 */
export function detectStepJump(snaps: readonly { ageH: number; basis: number }[]): { flagged: boolean; atH: number | null; jump: number | null } {
  const s = [...snaps].sort((a, b) => a.ageH - b.ageH);
  for (let i = 2; i < s.length; i++) {
    const a = s[i - 2];
    const b = s[i - 1];
    const c = s[i];
    if (a.ageH < EXO_MIN_START_H || b.ageH < EXO_MIN_START_H) continue;
    const prev = (b.basis - a.basis) / (b.ageH - a.ageH);
    const jump = c.basis - b.basis;
    const rate = jump / (c.ageH - b.ageH);
    if (prev > 0 && rate >= 3 * prev && jump >= 0.2 * b.basis && jump >= 500) return { flagged: true, atH: c.ageH, jump };
    if (prev <= 0 && rate > 0 && jump >= 0.2 * b.basis && jump >= 500) return { flagged: true, atH: c.ageH, jump };
  }
  return { flagged: false, atH: null, jump: null };
}
