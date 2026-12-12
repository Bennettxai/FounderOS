import { buildAudience } from "../view/audience";
import { buildPage } from "../view/pages";
import { buildAsk, buildSetup, buildSheet } from "../view/sheets";
import { PAGES, type PageName, type SheetKind } from "../view/types";
import { fixtureWorld, SCENARIOS, type Scenario } from "./worlds";

/** Every view of one fixture world, keyed like the internal API paths (fixtures for Go's fake). */
export function allViews(s: Scenario, opts: { sample?: boolean } = {}) {
  const w = fixtureWorld(s);
  const pages: Record<string, unknown> = {};
  for (const p of PAGES) pages[p] = buildPage(w, p, {}, opts);
  const sheets: Record<string, Record<string, unknown>> = { post: {}, event: {}, idea: {}, script: {}, test: {} };
  const pick: Record<SheetKind, string[]> = {
    post: w.posts.slice(0, 3).map((p) => p.id).concat(w.posts.filter((p) => !p.owned).slice(0, 2).map((p) => p.id)),
    event: w.events.map((e) => e.id),
    idea: w.ideas.map((i) => i.id),
    script: w.scripts.map((x) => x.id),
    test: [...w.tests.map((t) => t.id), "new"],
  };
  for (const k of Object.keys(pick) as SheetKind[]) for (const id of pick[k]) sheets[k][id] = buildSheet(w, k, id, opts);
  // Filtered builds the screens' tests need, keyed `page?query` (keys sorted), so a
  // stand-in serves what the fork answers for that query instead of re-deriving it.
  const variants: Record<string, unknown> = {};
  const queries: [string, Record<string, string>][] = [
    ["today", { period: "7" }],
    ["radar", { state: "open" }],
    ["radar", { class: "spike" }],
    ["breakouts", { dual_high: "1" }],
    ["breakouts", { mine: "1" }],
    // The platform pager (W10-03) and the network's Enter on its top creator (W10-16).
    ...[...new Set(w.posts.filter((p) => p.owned).map((p) => p.platform))].sort().map((platform): [string, Record<string, string>] => ["today", { platform }]),
    ...w.sources.filter((s) => s.kind === "tracked").slice(0, 1).map((s): [string, Record<string, string>] => ["breakouts", { creator: s.id, days: "30" }]),
    ...w.ideas.map((i): [string, Record<string, string>] => ["ideas", { idea: i.id }]),
  ];
  for (const [p, q] of queries) variants[variantKey(p, q)] = buildPage(w, p as PageName, q, opts);
  return { scenario: s, as_of: w.asOf, pages, variants, sheets, ask: buildAsk(w, "What broke out this week?", opts.sample), setup: buildSetup(w, opts.sample), audience: buildAudience(w) };
}

/** `page?k=v&…` with the keys sorted: how fixture variants are keyed. */
export function variantKey(page: string, q: Record<string, string>): string {
  const qs = Object.keys(q)
    .sort()
    .map((k) => `${k}=${q[k]}`)
    .join("&");
  return qs ? `${page}?${qs}` : page;
}

export { SCENARIOS };
