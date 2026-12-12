/** Ledger display rules and verdicts (M03 §6.4 M6, GladOS 06 §5.7). */

export const LEDGER_MIN_N = 5;
export const LEDGER_CHANCE_N = 20;

export type Verdict = "beats" | "at_chance" | "worse" | "not_enough";

/** "not enough yet" under n 5; under n 20 the value plus "at chance until n 20". */
export function ledgerText(valueText: string, n: number): string {
  if (n < LEDGER_MIN_N) return "not enough yet";
  if (n < LEDGER_CHANCE_N) return `${valueText} (n ${n}, at chance until n 20)`;
  return `${valueText} (n ${n})`;
}

export function hiddenPredictorLine(label: string, n: number): string {
  return `Hidden: ${label} has ${n} graded posts. It shows once it beats your normal on 20.`;
}

/** beats when the paired bootstrap 90 % lower bound is above 0 on 20 or more graded posts. */
export function verdictOf(n: number, lo: number | null, hi: number | null): Verdict {
  if (n < LEDGER_CHANCE_N || lo === null || hi === null) return "not_enough";
  if (lo > 0) return "beats";
  if (hi < 0) return "worse";
  return "at_chance";
}

export const PREDICTOR_LABEL: Record<string, string> = {
  creator_median: "Your normal",
  brody: "Your pick",
  sh_24h: "24-hour forecast",
};

export function calibrationSentence(band: string, landed: number, n: number): string {
  if (n < LEDGER_MIN_N) return `When your pick said ${band}: not enough yet (n ${n}).`;
  const tail = n < LEDGER_CHANCE_N ? `n ${n}, at chance until n 20` : `n ${n}`;
  return `When your pick said ${band}, it landed there ${landed} of ${n} times (${tail})`;
}
