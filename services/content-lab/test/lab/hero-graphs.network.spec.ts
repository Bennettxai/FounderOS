import { describe, expect, it } from "vitest";
import { fixtureWorld } from "@/modules/lab/fakes/worlds";
import { measuresOf } from "@/modules/lab/view/common";
import { creatorNetwork, HERO_GRAPH_COPY, LINKS_PER_CREATOR, NETWORK_CAP } from "@/modules/lab/view/hero-graphs";
import { buildPage } from "@/modules/lab/view/pages";
import type { TodayPageView } from "@/modules/lab/view/types";
import { addPost, addSource, cover, world } from "./hero-graphs.helpers";

/** W10-05: today.hero_graphs.network (GladOS creatorNetwork, W10 §7.1). */
const net = (w: ReturnType<typeof world>) => creatorNetwork(w, { m: measuresOf(w) });

describe("creator network: the link rule", () => {
  it("links two creators who covered the same launch (kind event), weighted by how many they share", () => {
    const w = world();
    const [a, b, c] = [addSource(w, 1), addSource(w, 2), addSource(w, 3)];
    const pa = [addPost(w, a, 2, 1), addPost(w, a, 3, 1)];
    const pb = [addPost(w, b, 2, 1), addPost(w, b, 3, 1)];
    const pc = addPost(w, c, 2, 1);
    cover(w, 1, [pa[0], pb[0]]);
    cover(w, 2, [pa[1], pb[1], pc]);
    const v = net(w);
    const byId = (id: string) => v.nodes.findIndex((x) => x.id === id);
    const edge = (x: string, y: string) => v.edges.find((e) => (e.a === byId(x) && e.b === byId(y)) || (e.a === byId(y) && e.b === byId(x)));
    expect(edge(a.id, b.id)).toMatchObject({ kind: "event", w: 1 });
    expect(edge(a.id, c.id)).toMatchObject({ kind: "event", w: 0.68 });
    expect(edge(b.id, c.id)).toMatchObject({ kind: "event", w: 0.68 });
  });

  it("links creators whose topic vectors are close (cosine at least 0.6, kind topic, weight 0 to 0.3), each to its two nearest", () => {
    const w = world();
    const s = [1, 2, 3, 4].map((i) => addSource(w, i));
    for (const x of s.slice(0, 3)) addPost(w, x, 2, 1, { topic: "video models launch", vector: true });
    addPost(w, s[3], 2, 1, { topic: "tax accounting for bakeries", vector: true });
    const v = net(w);
    expect(v.edges.length).toBe(3);
    for (const e of v.edges) {
      expect(e.kind).toBe("topic");
      expect(e.w).toBeGreaterThan(0);
      expect(e.w).toBeLessThanOrEqual(0.3);
    }
    const lone = v.nodes.findIndex((x) => x.id === s[3].id);
    expect(v.edges.some((e) => e.a === lone || e.b === lone)).toBe(false);
  });

  it("keeps each creator's 3 strongest links (k = 3)", () => {
    expect(LINKS_PER_CREATOR).toBe(3);
    const w = world();
    const hub = addSource(w, 1);
    const spokes = [2, 3, 4, 5, 6, 7].map((i) => addSource(w, i));
    // The hub shares 6 launches with spoke 0, 5 with spoke 1 ... 1 with spoke 5.
    let e = 0;
    spokes.forEach((sp, k) => {
      for (let j = 0; j < 6 - k; j++) {
        e++;
        cover(w, e, [addPost(w, hub, 2, 1), addPost(w, sp, 2, 1)]);
      }
    });
    const v = net(w);
    const hubAt = v.nodes.findIndex((x) => x.id === hub.id);
    const hubEdges = v.edges.filter((x) => x.a === hubAt || x.b === hubAt);
    // Every spoke keeps its one link (its own top 3), so all 6 stay; none of them is dropped for the hub's sake.
    expect(hubEdges.length).toBe(6);
    // A creator with more than 3 candidates keeps only its strongest 3 when the others don't need them.
    const w2 = world();
    const c = [1, 2, 3, 4, 5].map((i) => addSource(w2, i));
    const ps = c.map((x) => addPost(w2, x, 2, 1));
    cover(w2, 1, ps);
    const v2 = net(w2);
    for (let i = 0; i < v2.nodes.length; i++) expect(v2.edges.filter((x) => x.a === i || x.b === i).length).toBeLessThanOrEqual(4);
    expect(v2.edges.length).toBeLessThan(10);
  });
});

describe("creator network: nodes and layout", () => {
  it("sizes nodes by breakouts in the last 30 days, glows the ones with a breakout in the last 7, labels the top 3", () => {
    const w = world();
    const s = [1, 2, 3, 4].map((i) => addSource(w, i));
    addPost(w, s[0], 2, 4);
    addPost(w, s[0], 20, 3.5);
    addPost(w, s[0], 40, 5); // older than 30 days: not counted
    addPost(w, s[1], 12, 3.2);
    addPost(w, s[2], 3, 1.1);
    addPost(w, s[3], 5, 3.3);
    const v = net(w);
    expect(v.nodes.map((n) => [n.handle, n.breakouts, n.hot, n.size, n.labelled])).toEqual([
      ["@creator1", 2, true, 1, true],
      ["@creator2", 1, false, 0.5, true],
      ["@creator4", 1, true, 0.5, true],
      ["@creator3", 0, false, 0, false],
    ]);
    expect(v.max_breakouts).toBe(2);
    expect(v.nodes[0].href).toBe(`/lab/breakouts?creator=${s[0].id}&days=30`);
    expect(v.nodes[0].title).toBe("@creator1: 2 breakouts in 30 days");
  });

  it("lays out on the unit sphere, the same picture on every build, whatever order the creators load in", () => {
    const build = (reverse: boolean) => {
      const w = fixtureWorld("full");
      if (reverse) w.sources.reverse();
      return (buildPage(w, "today") as TodayPageView).hero_graphs.network;
    };
    const a = build(false);
    const b = build(true);
    expect(b.nodes).toEqual(a.nodes);
    expect(b.edges).toEqual(a.edges);
    for (const n of a.nodes) for (const k of ["x", "y", "z"] as const) expect(Math.abs(n[k])).toBeLessThanOrEqual(1);
    // Spread in all three axes, not a stick.
    for (const k of ["x", "y", "z"] as const) expect(Math.max(...a.nodes.map((n) => n[k])) - Math.min(...a.nodes.map((n) => n[k]))).toBeGreaterThan(0.5);
  });

  it("says when there are no post embeddings: only launch links draw", () => {
    const w = fixtureWorld("full");
    w.postVectors = {};
    const v = (buildPage(w, "today") as TodayPageView).hero_graphs.network;
    expect(v.edges.every((e) => e.kind === "event")).toBe(true);
    expect(v.summary).toContain(HERO_GRAPH_COPY.networkNoEmbeddings);
    const withVectors = (buildPage(fixtureWorld("full"), "today") as TodayPageView).hero_graphs.network;
    expect(withVectors.summary).not.toContain(HERO_GRAPH_COPY.networkNoEmbeddings);
    expect(withVectors.edges.some((e) => e.kind === "topic")).toBe(true);
  });

  it("over 150 creators draws the 150 with most breakouts and says how many", () => {
    expect(NETWORK_CAP).toBe(150);
    const w = world();
    for (let i = 1; i <= 160; i++) {
      const s = addSource(w, i);
      addPost(w, s, 3, i <= 10 ? 4 : 1);
    }
    const v = net(w);
    expect(v.drawn).toBe(150);
    expect(v.total).toBe(160);
    expect(v.nodes).toHaveLength(150);
    expect(v.nodes.slice(0, 10).every((n) => n.breakouts === 1)).toBe(true);
    expect(v.summary).toContain("The 150 with the most breakouts are drawn, of 160.");
    expect(v.summary.startsWith("160 tracked creators, 10 with breakouts in the last 30 days.")).toBe(true);
  });

  it("the summary is the aria text W10 §5.2 gives, with the top creator", () => {
    const v = (buildPage(fixtureWorld("full"), "today") as TodayPageView).hero_graphs.network;
    expect(v.summary).toMatch(/^12 tracked creators, \d+ with breakouts in the last 30 days\. Linked when they covered the same launch or share a topic; the \d+ strongest links are drawn\. Most breakouts: @creator\d+ \(\d+\)\.$/);
    expect(v.brief_finding).toEqual({ text: "Gemini 4 opened a window 30 hours ago; 2 tracked creators covered it, first looks broke out.", href: "#lab-brief" });
  });

  it("no tracked creators: empty, with Add creators; no Apify key: not configured", () => {
    const w = world();
    addSource(w, 1, "owned", "me");
    expect(net(w)).toMatchObject({ state: "empty", summary: "No tracked creators yet.", action: { label: "Add creators", href: "?setup=sources" }, nodes: [] });
    expect((buildPage(fixtureWorld("blocked"), "today") as TodayPageView).hero_graphs.network).toMatchObject({ state: "not_configured", nodes: [], action: null });
  });
});
