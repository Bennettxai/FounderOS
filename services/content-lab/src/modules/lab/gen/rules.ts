/** The deterministic script rule pack `rules-v1` (M03 §6.4 M4, GladOS 07 §7.6). */

export const RULEPACK_VERSION = "rules-v1";

export type SectionType = "hook" | "setup" | "claim" | "demo" | "evidence" | "reveal" | "payoff" | "cta" | "body";
export type ScriptSection = { type: SectionType; spoken: string; onScreen?: string; startPct: number; endPct: number };
export type Loop = { id: string; question: string; answer: string; opens: number; closes: number | null };
export type ScriptBody = {
  platform: string;
  sections: ScriptSection[];
  loops: Loop[];
  withheld: string;
  peakSection: number | null;
  endType: "payoff" | "callback" | "cta" | "fade" | null;
  cta: string;
  react?: boolean;
};

export type RuleResult = { id: string; severity: "block" | "warn" | "info"; ok: boolean; label: string; detail: string; section: number | null; source: string };

const STOP = new Set(["that", "this", "with", "from", "your", "have", "what", "when", "then", "they", "them", "there", "about", "into", "just", "will", "make"]);
const content = (s: string) => s.toLowerCase().split(/[^a-z0-9$%]+/).filter((w) => w.length >= 4 && !STOP.has(w));
const NUMBER = /^[$]?[\d.,]+[%kKmM]?$/;

/** A number, or a capitalised word that is not the first word and not "I": a referent. */
export function hasReferent(hook: string): boolean {
  const toks = hook.split(/\s+/).map((t) => t.replace(/^[.,!?:;"'()]+|[.,!?:;"'()]+$/g, "")).filter(Boolean);
  return toks.some((t, i) => NUMBER.test(t) || (i > 0 && t !== "I" && /^[A-Z][a-zA-Z0-9]+/.test(t)));
}

export function runRules(b: ScriptBody): RuleResult[] {
  const out: RuleResult[] = [];
  const hook = b.sections[0]?.spoken ?? "";
  out.push({ id: "hook-concreteness", severity: "info", ok: true, label: "Hook concreteness", detail: "Lexicon not installed. Fetch it in Setup.", section: 0, source: "Aubin Le Quere and Matias 2025" });

  const leaked = content(b.withheld).find((w) => hook.toLowerCase().split(/[^a-z0-9$%]+/).filter((x) => x === w).length > 1);
  const refDetail = !hasReferent(hook)
    ? "No named tool, number or person in the hook."
    : !b.withheld.trim()
      ? "The script does not say what the hook holds back."
      : leaked
        ? `The hook gives away what it should hold back: "${leaked}".`
        : "One referent, one withheld fact.";
  out.push({ id: "hook-referent", severity: "warn", ok: refDetail === "One referent, one withheld fact.", label: "One referent, one withheld fact", detail: refDetail, section: 0, source: "Loewenstein 1994; Kang et al. 2009" });

  if (b.loops.length === 0) {
    out.push({ id: "loops-closed", severity: "info", ok: true, label: "Loops closed", detail: "No loops declared.", section: null, source: "Kang et al. 2009" });
  } else {
    const bad = b.loops.map((l) => {
      if (l.closes === null || l.closes < l.opens) return { l, why: `Loop ${l.id} opens in ${b.sections[l.opens]?.type ?? "the hook"} and never closes.` };
      const spoken = (b.sections[l.closes]?.spoken ?? "").toLowerCase();
      if (!content(l.answer).some((w) => spoken.includes(w))) return { l, why: `Loop ${l.id}'s answer is not in ${b.sections[l.closes]?.type ?? "that section"}.` };
      return null;
    }).filter(Boolean) as { l: Loop; why: string }[];
    out.push({ id: "loops-closed", severity: "block", ok: bad.length === 0, label: "Loops closed", detail: bad[0]?.why ?? "Every loop closes.", section: bad[0]?.l.closes ?? null, source: "Kang et al. 2009" });
    const promise = b.loops.find((l) => l.opens === 0);
    const at = promise && promise.closes !== null ? b.sections[promise.closes]?.endPct ?? 100 : null;
    out.push({ id: "promise-by-80", severity: "warn", ok: at !== null && at <= 80, label: "Promise paid by 80 %", detail: at === null ? "The hook's promise is never paid." : at <= 80 ? `The hook's promise is paid at ${at}%.` : `The hook's promise is paid at ${at}%. Pay it before 80%.`, section: promise?.closes ?? null, source: "Alaybek et al. 2022" });
  }
  const late = (b.peakSection !== null && (b.sections[b.peakSection]?.startPct ?? 0) >= 75) || b.sections.some((s) => s.startPct >= 75 && (s.type === "reveal" || s.type === "payoff"));
  out.push({ id: "late-peak", severity: "warn", ok: late, label: "Second peak late", detail: late ? "A second peak lands in the last quarter." : "No second peak in the last quarter.", section: b.peakSection, source: "Alaybek et al. 2022 (peak-end, r 0.58)" });
  const lastNonCta = [...b.sections].reverse().find((s) => s.type !== "cta");
  const endOk = lastNonCta?.type === "payoff" || lastNonCta?.type === "reveal" || b.endType === "payoff" || b.endType === "callback";
  out.push({ id: "end-on-payoff", severity: "warn", ok: endOk, label: "Ends on the payoff", detail: endOk ? "Ends on the payoff." : `The script ends on ${lastNonCta?.type ?? "nothing"}. End on the payoff or a callback, then the CTA.`, section: null, source: "Alaybek et al. 2022" });
  const ctas = b.sections.filter((s) => s.type === "cta").length;
  const ctaSentences = b.cta.split(/[.!?]\s+/).filter((s) => s.trim()).length;
  const n = Math.max(ctas, ctaSentences);
  out.push({ id: "one-cta", severity: "warn", ok: n <= 1, label: "One CTA", detail: n <= 1 ? "One CTA." : `${n} CTAs. Keep one.`, section: null, source: "GladOS 07 §7.6.3" });
  if (b.react) {
    const own = b.sections.some((s) => ["demo", "evidence", "claim", "reveal", "payoff"].includes(s.type) && /\b(I|I'm|I've|I'd|my|me)\b/.test(s.spoken) && s.spoken.split(/\s+/).length >= 20);
    out.push({ id: "originality", severity: "block", ok: own, label: "An own beat", detail: own ? "Has a beat only you could make." : "A react needs one beat of your own: something you did or saw, 20 words or more.", section: null, source: "GladOS 07 §7.6.4" });
  }
  const text = b.sections.map((s) => s.spoken).join(" ").toLowerCase();
  if (b.platform === "linkedin") {
    const bait = /\b(comment|like|share) (if|below|yes)\b|\bagree\?/.test(text);
    out.push({ id: "risk-linkedin-bait", severity: "warn", ok: !bait, label: "No engagement bait", detail: bait ? "Engagement bait cuts LinkedIn reach." : "No engagement bait.", section: null, source: "LinkedIn 2024 feed notes" });
  }
  if (b.platform === "twitter") {
    const hostile = /\b(idiot|stupid|morons?|clowns?)\b/.test(text);
    out.push({ id: "risk-x-hostility", severity: "warn", ok: !hostile, label: "No hostility", detail: hostile ? "Hostile words score as negative signals on X." : "No hostility.", section: null, source: "xai-org/x-algorithm 2026-08-13" });
  }
  return out;
}

/** A version passes when every block rule is ok. */
export const passes = (rules: readonly RuleResult[]) => rules.every((r) => r.severity !== "block" || r.ok);
