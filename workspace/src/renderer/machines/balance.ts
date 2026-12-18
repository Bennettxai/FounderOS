import type { MiosaUsageResult } from '../../shared/machines';

export type Usage = Extract<MiosaUsageResult, { ok: true }>;
type Balance =
  | { mode: 'exact'; used: number; left: number }
  | { mode: 'estimated'; used: number; left: number; rate: number }
  | { mode: 'unknown'; used: number | null; left: null };

export function tokenBalance({ tokensIn, tokensOut, balanceCredits, aiCredits, tokenLimit }: Usage): Balance {
  const used = tokensIn !== null && tokensOut !== null && Number.isSafeInteger(tokensIn + tokensOut)
    ? tokensIn + tokensOut : null;
  if (tokenLimit !== null && used !== null) {
    return { used, left: Math.max(0, tokenLimit - used), mode: 'exact' };
  }
  if (used && aiCredits && balanceCredits !== null) {
    const rate = used / aiCredits;
    const left = Math.floor(Math.max(0, balanceCredits) * rate);
    if (Number.isSafeInteger(left)) return { used, left, rate, mode: 'estimated' };
  }
  return { used, left: null, mode: 'unknown' };
}
