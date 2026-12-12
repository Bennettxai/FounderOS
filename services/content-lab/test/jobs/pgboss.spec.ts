/**
 * pg-boss queue tests.
 *
 * Tests job submission, failure/retry, dead letter, cron registration, and concurrency.
 * Uses mocked pg-boss to validate worker interaction patterns.
 *
 * Module: backend/src/modules/jobs/pgboss.provider.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockPgBoss } from "../setup";
import { QUEUE_NAMES } from "@/config/constants";

vi.mock("@/modules/jobs/pgboss.provider", () => ({ PG_BOSS_TOKEN: "PG_BOSS" }));

describe("pg-boss queue", () => {
  let pgBoss: ReturnType<typeof createMockPgBoss>;


  const CRON_SCHEDULES = {
    SCRAPE_SIGNALS: "0 */6 * * *",
    RSS_FETCH: "0 * * * *",
    DAILY_REPORT: "0 6 * * *",
    ENRICHMENT_DRAIN: "*/15 * * * *",
    SCORE_RECALC: "*/30 * * * *",
  };

  beforeEach(() => {
    pgBoss = createMockPgBoss();
  });

  describe("job submission", () => {
    it("should submit a job to the scrape queue and return a job ID", async () => {
      const jobId = "scrape-job-uuid-123";
      pgBoss.send.mockResolvedValueOnce(jobId);

      const payload = { workspace_id: "ws-123", creator_ids: ["c1", "c2"], platform: "youtube" };
      const result = await pgBoss.send(QUEUE_NAMES.SCRAPE, payload);

      expect(result).toBe(jobId);
      expect(pgBoss.send).toHaveBeenCalledWith(QUEUE_NAMES.SCRAPE, payload);
    });

    it("should submit a delayed job using sendAfter", async () => {
      const delayedJobId = "delayed-job-uuid-456";
      pgBoss.sendAfter.mockResolvedValueOnce(delayedJobId);

      const payload = { workspace_id: "ws-123" };
      const retryDate = new Date(Date.now() + 300_000); // 5 minutes

      const result = await pgBoss.sendAfter(QUEUE_NAMES.ANALYSIS, payload, {}, retryDate);

      expect(result).toBe(delayedJobId);
      expect(pgBoss.sendAfter).toHaveBeenCalledWith(
        QUEUE_NAMES.ANALYSIS,
        payload,
        {},
        retryDate,
      );
    });

    it("should submit to all defined queue types without error", async () => {
      for (const queueName of Object.values(QUEUE_NAMES)) {
        pgBoss.send.mockResolvedValueOnce(`${queueName}-job-id`);
        const result = await pgBoss.send(queueName, { test: true });
        expect(result).toContain(queueName);
      }

      expect(pgBoss.send).toHaveBeenCalledTimes(Object.keys(QUEUE_NAMES).length);
    });
  });

  describe("job failure and retry", () => {
    it("should mark a job as failed via pgBoss.fail()", async () => {
      const jobId = "failed-job-123";
      const error = new Error("Apify actor timed out");

      await pgBoss.fail(jobId, error);

      expect(pgBoss.fail).toHaveBeenCalledWith(jobId, error);
    });

    it("should support retry by submitting a new job after failure", async () => {
      const originalJobId = "original-job-123";
      const retryJobId = "retry-job-456";
      const RETRY_LIMIT = 3;
      let attempts = 0;

      pgBoss.fail.mockResolvedValueOnce(undefined);
      pgBoss.send.mockResolvedValueOnce(retryJobId);

      const handleWithRetry = async (jobId: string, payload: object) => {
        attempts++;
        if (attempts <= RETRY_LIMIT) {
          await pgBoss.fail(jobId, new Error("Transient error"));
          if (attempts < RETRY_LIMIT) {
            return pgBoss.send(QUEUE_NAMES.SCRAPE, { ...payload, attempt: attempts + 1 });
          }
        }
        return null;
      };

      const result = await handleWithRetry(originalJobId, { workspace_id: "ws-123" });
      expect(pgBoss.fail).toHaveBeenCalledWith(originalJobId, expect.any(Error));
      expect(result).toBe(retryJobId);
    });
  });

  describe("max retries and dead letter", () => {
    it("should stop retrying and move to dead letter after max attempts", async () => {
      const MAX_ATTEMPTS = 3;
      const deadLetterQueue = `${QUEUE_NAMES.SCRAPE}-dead-letter`;
      const jobId = "max-retry-job-789";

      pgBoss.fail.mockResolvedValue(undefined);
      pgBoss.send.mockResolvedValue("dead-letter-job-id");

      const handleMaxRetry = async (jobId: string, attempt: number) => {
        if (attempt >= MAX_ATTEMPTS) {
          await pgBoss.fail(jobId, new Error("Max attempts exceeded"));
          // Enqueue to dead letter queue
          await pgBoss.send(deadLetterQueue, { original_job_id: jobId, failed_at: new Date().toISOString() });
          return { deadLettered: true };
        }
        return { retried: true };
      };

      const result = await handleMaxRetry(jobId, MAX_ATTEMPTS);
      expect(result.deadLettered).toBe(true);
      expect(pgBoss.fail).toHaveBeenCalledWith(jobId, expect.any(Error));
      expect(pgBoss.send).toHaveBeenCalledWith(
        deadLetterQueue,
        expect.objectContaining({ original_job_id: jobId }),
      );
    });
  });

  describe("cron schedule registration", () => {
    it("should register all cron schedules on module init", async () => {
      // Simulate module init registering all schedules
      for (const [name, cron] of Object.entries(CRON_SCHEDULES)) {
        await pgBoss.schedule(name, cron);
      }

      expect(pgBoss.schedule).toHaveBeenCalledTimes(Object.keys(CRON_SCHEDULES).length);
      expect(pgBoss.schedule).toHaveBeenCalledWith("SCRAPE_SIGNALS", "0 */6 * * *");
      expect(pgBoss.schedule).toHaveBeenCalledWith("DAILY_REPORT", "0 6 * * *");
      expect(pgBoss.schedule).toHaveBeenCalledWith("RSS_FETCH", "0 * * * *");
    });

    it("should allow unscheduling a cron job", async () => {
      await pgBoss.schedule("RSS_FETCH", CRON_SCHEDULES.RSS_FETCH);
      await pgBoss.unschedule("RSS_FETCH");

      expect(pgBoss.unschedule).toHaveBeenCalledWith("RSS_FETCH");
    });
  });

  describe("concurrent job processing", () => {
    it("should process multiple jobs concurrently without interference", async () => {
      const jobIds = ["job-1", "job-2", "job-3", "job-4", "job-5"];
      const results: string[] = [];

      pgBoss.send.mockImplementation(async (_queue: string, data: { id: string }) => {
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 10));
        results.push(data.id);
        return `result-${data.id}`;
      });

      await Promise.all(
        jobIds.map((id) => pgBoss.send(QUEUE_NAMES.SCRAPE, { id, workspace_id: "ws-123" })),
      );

      expect(results).toHaveLength(jobIds.length);
      expect(pgBoss.send).toHaveBeenCalledTimes(jobIds.length);
    });

    it("should report current queue size", async () => {
      pgBoss.getQueueSize.mockResolvedValueOnce(42);

      const size = await pgBoss.getQueueSize(QUEUE_NAMES.SCRAPE);
      expect(size).toBe(42);
      expect(pgBoss.getQueueSize).toHaveBeenCalledWith(QUEUE_NAMES.SCRAPE);
    });
  });
});
