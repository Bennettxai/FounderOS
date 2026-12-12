import { describe, expect, it } from "vitest";
import { createIdea, prepareIdeas, IdeaError, GroundingError, type IdeaMaterial } from "@/modules/lab/gen/ideas";
import { groundingMessage } from "@/modules/lab/gen/grounding";

const base = (): IdeaMaterial => ({
  clusters: [{ id: "c1", label: "agents", postIds: ["p1", "p2"] }],
  events: [{ id: "e1", name: "Gemini 4 launch", windowState: "open", taken: [] }],
  posts: [
    { postId: "p1", isBreakout: true, owned: false, angle: "how_to", eventId: "e1", confidence: "high", text: "Gemini 4 how to" },
    { postId: "p2", isBreakout: false, owned: false, angle: "how_to", eventId: "e1", confidence: "high", text: "Gemini 4 setup" },
    { postId: "p3", isBreakout: true, owned: true, angle: "how_to", eventId: "e1", confidence: "high", text: "Gemini 4 mine" },
  ],
  recentIdeas: [],
  exhaustedAngles: [],
  formats: [],
});

describe("the grounding rule (M03-S11, GladOS 07 §7.4.1)", () => {
  it("the sentence for g 1", () => {
    expect(groundingMessage(1)).toBe("Found 1 breakout on this angle. An idea needs 2 to be grounded.");
    expect(groundingMessage(0)).toBe("Found 0 breakouts on this angle. An idea needs 2 to be grounded.");
  });

  it("from_event with g 1 answers 422 before any prompt is built", () => {
    let calls: unknown = null;
    try {
      calls = prepareIdeas(base(), { action: "from_event", event_id: "e1", angle: "how_to" }).calls;
    } catch (e) {
      expect(e).toBeInstanceOf(GroundingError);
      expect((e as GroundingError).status).toBe(422);
      expect((e as GroundingError).message).toBe("Found 1 breakout on this angle. An idea needs 2 to be grounded.");
    }
    expect(calls).toBeNull();
  });

  it("create with g 1 answers 422; owned posts never count", () => {
    expect(() => createIdea(base(), { title: "How to set up Gemini 4", angle: "how_to", event_id: "e1" })).toThrow(GroundingError);
  });

  it("two breakouts ground it", () => {
    const m = base();
    m.posts[1].isBreakout = true;
    expect(createIdea(m, { title: "How to set up Gemini 4", angle: "how_to", event_id: "e1" }).grounding).toHaveLength(2);
    expect(prepareIdeas(m, { action: "from_event", event_id: "e1", angle: "how_to" }).calls).toHaveLength(1);
  });

  it("short titles, closed windows and unknown events are refused", () => {
    expect(() => createIdea(base(), { title: "short", angle: "how_to" })).toThrow(IdeaError);
    const m = base();
    m.events[0].windowState = "closed";
    expect(() => prepareIdeas(m, { action: "from_event", event_id: "e1" })).toThrow("This window has closed.");
    expect(() => prepareIdeas(base(), { action: "from_event", event_id: "zz" })).toThrow("This launch is no longer tracked.");
  });

  it("generate builds 3 rounds", () => {
    expect(prepareIdeas(base(), { action: "generate" }).calls.map((c) => c.round)).toEqual([1, 2, 3]);
  });
});
