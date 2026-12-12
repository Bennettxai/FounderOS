import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { MONEY_QUEUES, QUEUE_NAMES } from "@/config/constants";
import { LAB_SCHEDULES, LabWorkers } from "@/modules/lab/lab.module";
import { ScrapeWorker } from "@/modules/scraping/scrape.worker";
import { MemoryBoss } from "../db/boss";
import { cronDue } from "@/modules/internal/lab.service";

describe("schedules under FOS_MODE=1 (M03 W4)", () => {
  it("the pg-boss schedule holds no money queue", async () => {
    process.env["FOS_MODE"] = "1";
    const boss = new MemoryBoss();
    const lab = new LabWorkers({} as never, {} as never, {} as never, { get: () => undefined } as never, boss as never);
    await lab.onModuleInit();
    const scrape = new ScrapeWorker({} as never, {} as never, boss as never);
    await scrape.onModuleInit();
    expect(boss.scheduled.map((s) => s.queue).filter((q) => MONEY_QUEUES.includes(q))).toEqual([]);
    expect(boss.unscheduled).toContain(QUEUE_NAMES.SCRAPE);
    expect(boss.scheduled.map((s) => s.queue).sort()).toEqual(LAB_SCHEDULES.map((s) => s.queue).sort());
  });
  it("cron matcher", () => {
    expect(cronDue("*/30 * * * *", new Date("2026-11-23T10:30:00Z"))).toBe(true);
    expect(cronDue("*/30 * * * *", new Date("2026-11-23T10:31:00Z"))).toBe(false);
    expect(cronDue("0 7-23 * * *", new Date("2026-11-23T06:00:00Z"))).toBe(false);
    expect(cronDue("0 7-23 * * *", new Date("2026-11-23T07:00:00Z"))).toBe(true);
  });
});
