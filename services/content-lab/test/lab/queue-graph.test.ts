import { describe, expect, it } from "vitest";
import { queueGraph } from "../../scripts/queue-graph";
import { QUEUE_NAMES } from "@/config/constants";

describe("queue graph (M03 W1)", () => {
  it("every boss.work(q) has a producer and every send has a worker", () => {
    expect(queueGraph().problems).toEqual([]);
  });
  it("analysis, insights and daily-report are wired; ai-analyze is gone", () => {
    const g = queueGraph();
    for (const q of [QUEUE_NAMES.ANALYSIS, QUEUE_NAMES.INSIGHTS, QUEUE_NAMES.DAILY_REPORT, QUEUE_NAMES.LAB_RUN, QUEUE_NAMES.LAB_MEASURE]) {
      expect(g.consumers.has(q), q).toBe(true);
      expect(g.producers.has(q), q).toBe(true);
    }
    expect(Object.values(QUEUE_NAMES)).not.toContain("ai-analyze");
  });
});
