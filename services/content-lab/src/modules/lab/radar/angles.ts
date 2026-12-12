/** Launch angles and the recommendation (M03 §6.4 M5, GladOS 05 §12.4). Never returns null. */

export const ANGLES = ["first_look", "real_examples", "hours_spent", "comparison", "how_to", "money", "drama", "other"] as const;
export type LaunchAngle = (typeof ANGLES)[number];
export type AngleId = Exclude<LaunchAngle, "other">;
export const ANGLE_ORDER: readonly AngleId[] = ["first_look", "real_examples", "hours_spent", "comparison", "how_to", "money", "drama"];
export const ANGLE_PRIOR_ORDER: readonly AngleId[] = ["real_examples", "first_look", "hours_spent", "how_to", "comparison", "drama", "money"];
export const ANGLE_LABEL: Record<LaunchAngle, string> = {
  first_look: "First look",
  real_examples: "Real examples",
  hours_spent: "Hours spent",
  comparison: "Comparison",
  how_to: "How to",
  money: "Money",
  drama: "Drama",
  other: "Other",
};
export const ALL_TAKEN_COPY = "Every angle is taken. A depth play (a full course) is the late move that still broke out.";

export type AngleOwnStats = Partial<Record<LaunchAngle, { median: number; n: number }>>;

export function recommendAngle(input: { taken: Iterable<string>; windowState?: "open" | "closing" | "closed" | null; own?: AngleOwnStats }): {
  angle: AngleId;
  allTaken: boolean;
  copy: string;
} {
  const taken = new Set(input.taken);
  const own = input.own ?? {};
  let order = [...ANGLE_PRIOR_ORDER];
  if (order.every((a) => (own[a]?.n ?? 0) >= 5)) order = [...order].sort((a, b) => (own[b]!.median - own[a]!.median));
  if (input.windowState === "closing" || input.windowState === "closed") order = ["how_to", ...order.filter((a) => a !== "how_to")];
  const free = order.find((a) => !taken.has(a));
  if (free) return { angle: free, allTaken: false, copy: `Recommended: ${ANGLE_LABEL[free]}. No tracked creator has used it yet.` };
  const rated = ANGLE_ORDER.filter((a) => (own[a]?.n ?? 0) >= 5).sort((a, b) => own[b]!.median - own[a]!.median);
  return { angle: rated[0] ?? "first_look", allTaken: true, copy: ALL_TAKEN_COPY };
}

/** Keyword rules that tag a covering post's angle, first match wins (GladOS 05 §12.2; how_to before first_look). `other` when nothing matches. */
export const ANGLE_RULES: readonly [LaunchAngle, RegExp][] = [
  ["hours_spent", /\bI (spent|tested|used|tried)\b.{0,25}\b\d+\s*(hours?|hrs|days|weeks)\b|\b\d+\s*hours (with|of|using|in)\b/i],
  ["comparison", /\bvs\.?\b|\bversus\b|\bbetter than\b|\bcompared?\b|\b(beats|destroys|kills)\b/i],
  ["money", /\b(make|made|making|earn\w*)\b.{0,20}(\$|money)|\bmoney\b|\bincome\b|\bside hustle\b|\$\d/i],
  ["drama", /\b(dead|dangerous|scary|warning|lawsuit|banned|leak(ed)?|fired|controvers\w*|safety|jobs?)\b/i],
  ["how_to", /\bhow to\b|\btutorial\b|\bstep[- ]by[- ]step\b|\bguide\b|\bcourse\b|\bbeginners?\b|\bset ?up\b|\binstall\b/i],
  // GladOS's `things (it|you) can do` misses its own example "28 Insane Things Astra Can Do": any subject within 20 characters.
  ["real_examples", /\bexamples?\b|\buse cases?\b|\bthings .{0,20}\bcan do\b|\bways to use\b|\bI built\b|\bbuilt .{0,20}\bwith\b/i],
  ["first_look", /\bfirst (look|impressions?)\b|\bis (here|out)\b|\bjust (dropped|launched|released)\b|\bit'?s (here|out)\b|\bhands[- ]on\b|\bintroducing\b/i],
];

export function angleByRule(text: string): LaunchAngle {
  for (const [angle, re] of ANGLE_RULES) if (re.test(text)) return angle;
  return "other";
}
