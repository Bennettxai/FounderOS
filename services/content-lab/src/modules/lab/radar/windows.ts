/** The window model (M03 §6.4 M5, GladOS 05 §10). */

export type EventClass = "spike" | "adopted" | "unknown";
export type WindowState = "open" | "closing" | "closed";
export type Novelty = "new_category" | "new_flagship" | "new_surface" | "point_release" | "ecosystem";

export const WINDOW_HOURS: Record<EventClass, { open: number; closing: number }> = {
  spike: { open: 72, closing: 168 },
  adopted: { open: 168, closing: 504 },
  unknown: { open: 72, closing: 168 },
};
export const CROWD_SHARE = 0.6;
export const CROWD_MIN_CREATORS = 5;

const H = 3_600_000;

export type WindowInput = {
  klass: EventClass;
  opensAt: string; // t0, or wave_started_at for adopted
  coveredCreators: number;
  activeTrackedCreators: number;
  latestCoverRatios?: readonly number[]; // newest first, rated posts only
};

export type Window = { state: WindowState; opensAt: string; closingAt: string; closesAt: string; progress: number; reason: string | null };

export function windowFor(e: WindowInput, now: string): Window {
  const t0 = Date.parse(e.opensAt);
  const clock = WINDOW_HOURS[e.klass];
  const closingAt = t0 + clock.open * H;
  const closesAt = t0 + clock.closing * H;
  const n = Date.parse(now);
  let state: WindowState = n < closingAt ? "open" : n < closesAt ? "closing" : "closed";
  let reason: string | null = null;
  if (state === "open") {
    const share = e.activeTrackedCreators > 0 ? e.coveredCreators / e.activeTrackedCreators : 0;
    // The crowd rule closes a window only with at least 5 active tracked creators.
    if (e.activeTrackedCreators >= CROWD_MIN_CREATORS && share >= CROWD_SHARE) {
      state = "closing";
      reason = `${e.coveredCreators} of ${e.activeTrackedCreators} creators have covered it`;
    } else if ((e.latestCoverRatios?.length ?? 0) >= 3) {
      const r = [...e.latestCoverRatios!.slice(0, 3)].sort((a, b) => a - b)[1];
      if (r < 1) {
        state = "closing";
        reason = "The last 3 posts on it ran under their creators' normal";
      }
    }
  }
  const progress = Math.min(1, Math.max(0, (n - t0) / (closesAt - t0)));
  return { state, opensAt: new Date(t0).toISOString(), closingAt: new Date(closingAt).toISOString(), closesAt: new Date(closesAt).toISOString(), progress, reason };
}

/** Text for "closes in": "2 days", "5 hours", "closed". */
export function closesInText(w: Window, now: string): string {
  if (w.state === "closed") return "closed";
  const h = (Date.parse(w.state === "open" ? w.closingAt : w.closesAt) - Date.parse(now)) / H;
  if (h >= 48) return `${Math.round(h / 24)} days`;
  if (h >= 1) return `${Math.round(h)} hours`;
  return "under an hour";
}

export const SEED_FAMILIES = ["gpt", "claude", "gemini", "llama", "grok", "qwen", "deepseek", "mistral", "sora", "veo"];

/** Deterministic novelty tag (rules N1 to N4); null means the LLM step would decide (not run here). */
export function noveltyByRule(name: string, families: { vendor: boolean; github: boolean; hf: boolean }): Novelty | null {
  const t = name.toLowerCase();
  const fam = SEED_FAMILIES.find((f) => t.includes(f));
  if (/\b(comes to|now in|available in|in (chatgpt|gemini|claude|copilot|the api))\b/i.test(name) && fam) return "new_surface";
  if (fam && /\b\d+\.\d+/.test(t)) return "point_release";
  if (fam && /\b\d+\b/.test(t)) return "new_flagship";
  if (!families.vendor && (families.github || families.hf) && !fam) return "ecosystem";
  return null;
}
