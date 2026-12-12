import { cosine } from "./embed";

/** Greedy MMR with quotas (M03 §6.4 M4, GladOS 07 §7.3.5). */

export const BATCH_K = 10;
export const MMR_LAMBDA = 0.6;
export const VS_TAIL_P = 0.1;
export const QUOTAS = { maxPerHookCell: 2, maxPerTopic: 3, minHookForms: 4, minUntakenAngles: 4, minTail: 2 } as const;

export type MmrCandidate = {
  id: string;
  title: string;
  rel: number;
  vector: readonly number[];
  hookForm: string;
  trigger: string;
  topic: string; // cluster or event id
  untaken: boolean;
  probability: number;
};

type Quotas = { maxPerHookCell: number; maxPerTopic: number; minHookForms: number; minUntakenAngles: number; minTail: number };

export function mmrSelect(pool: readonly MmrCandidate[], k = BATCH_K, lambda = MMR_LAMBDA, quotas: Quotas = QUOTAS): { selected: MmrCandidate[]; unmet: string[] } {
  const left = [...pool];
  const S: MmrCandidate[] = [];
  const cell = (c: MmrCandidate) => `${c.hookForm}+${c.trigger}`;
  const forms = () => new Set(S.map((c) => c.hookForm)).size;
  const untaken = () => S.filter((c) => c.untaken).length;
  const tail = () => S.filter((c) => c.probability < VS_TAIL_P).length;

  while (S.length < k && left.length > 0) {
    let cand = left.filter(
      (c) => S.filter((s) => cell(s) === cell(c)).length < quotas.maxPerHookCell && S.filter((s) => s.topic === c.topic).length < quotas.maxPerTopic,
    );
    if (cand.length === 0) break;
    const supply = {
      forms: new Set([...S, ...cand].map((c) => c.hookForm)).size >= quotas.minHookForms || cand.some((c) => !S.some((s) => s.hookForm === c.hookForm)),
      untaken: cand.some((c) => c.untaken),
      tail: cand.some((c) => c.probability < VS_TAIL_P),
    };
    const deficits = {
      forms: supply.forms ? Math.max(0, quotas.minHookForms - forms()) : 0,
      untaken: supply.untaken ? Math.max(0, quotas.minUntakenAngles - untaken()) : 0,
      tail: supply.tail ? Math.max(0, quotas.minTail - tail()) : 0,
    };
    if (deficits.forms + deficits.untaken + deficits.tail >= k - S.length) {
      const helps = cand.filter(
        (c) =>
          (deficits.forms > 0 && !S.some((s) => s.hookForm === c.hookForm)) ||
          (deficits.untaken > 0 && c.untaken) ||
          (deficits.tail > 0 && c.probability < VS_TAIL_P),
      );
      if (helps.length > 0) cand = helps;
    }
    const score = (c: MmrCandidate) => lambda * c.rel - (1 - lambda) * (S.length ? Math.max(...S.map((s) => cosine(c.vector, s.vector))) : 0);
    cand.sort((a, b) => score(b) - score(a) || b.rel - a.rel || a.probability - b.probability || a.title.localeCompare(b.title));
    const pick = cand[0];
    S.push(pick);
    left.splice(left.indexOf(pick), 1);
  }
  const unmet: string[] = [];
  if (forms() < quotas.minHookForms) unmet.push("hook_forms");
  if (untaken() < quotas.minUntakenAngles) unmet.push("untaken_angles");
  if (tail() < quotas.minTail) unmet.push("tail");
  return { selected: S, unmet };
}
