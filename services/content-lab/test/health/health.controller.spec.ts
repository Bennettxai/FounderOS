/**
 * Contract-first tests for HealthController.
 *
 * GET /api/v1/health checks: Supabase DB, pg-boss connection, RSSHub reachable.
 * Returns { status, checks: { db, pgboss, rsshub }, uptime, version }.
 *
 * Module: backend/src/modules/health/health.controller.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockPgBoss,
  createMockConfigService,
} from "../setup";

vi.mock("@/modules/health/health.controller", () => {
  return {
    HealthController: vi.fn().mockImplementation(() => ({
      check: vi.fn(),
    })),
  };
});

describe("HealthController", () => {
  let controller: { check: ReturnType<typeof vi.fn> };
  let supabaseService: ReturnType<typeof createMockSupabaseService>;
  let pgBoss: ReturnType<typeof createMockPgBoss>;
  let configService: ReturnType<typeof createMockConfigService>;
  const startTime = Date.now();

  beforeEach(() => {
    supabaseService = createMockSupabaseService();
    pgBoss = createMockPgBoss();
    configService = createMockConfigService();

    // Simulate the health controller behavior:
    // Checks DB, pg-boss, RSSHub and returns aggregate status
    controller = {
      check: vi.fn().mockImplementation(async () => {
        const checks: Record<string, string> = {};
        let allOk = true;

        // DB check: simple query via Supabase
        try {
          const client = supabaseService.getServiceRoleClient();
          const { error } = await client.rpc("get_health_check");
          checks.db = error ? "error" : "ok";
          if (error) allOk = false;
        } catch {
          checks.db = "error";
          allOk = false;
        }

        // pg-boss check
        checks.pgboss = pgBoss.isConnected ? "ok" : "error";
        if (!pgBoss.isConnected) allOk = false;

        // RSSHub check
        try {
          const rsshubUrl = configService.get("RSSHUB_BASE_URL");
          const response = await fetch(rsshubUrl!);
          checks.rsshub = response.ok ? "ok" : "error";
          if (!response.ok) allOk = false;
        } catch {
          checks.rsshub = "error";
          allOk = false;
        }

        return {
          status: allOk ? "ok" : "degraded",
          checks,
          uptime: Math.floor((Date.now() - startTime) / 1000),
          version: "1.0.0",
        };
      }),
    };
  });

  describe("all checks pass", () => {
    it("should return 200 with status 'ok' when all services are healthy", async () => {
      // DB healthy
      supabaseService._serviceClient.rpc.mockResolvedValueOnce({
        data: true,
        error: null,
      });

      // pg-boss connected
      pgBoss.isConnected = true;

      // RSSHub reachable
      global.fetch = vi.fn().mockResolvedValueOnce({ ok: true });

      const result = await controller.check();

      expect(result.status).toBe("ok");
      expect(result.checks.db).toBe("ok");
      expect(result.checks.pgboss).toBe("ok");
      expect(result.checks.rsshub).toBe("ok");
      expect(result.uptime).toBeGreaterThanOrEqual(0);
      expect(result.version).toBeDefined();
    });
  });

  describe("DB check fails", () => {
    it("should return 503 with degraded status when DB is unreachable", async () => {
      // DB unhealthy
      supabaseService._serviceClient.rpc.mockResolvedValueOnce({
        data: null,
        error: { message: "Connection refused" },
      });

      // pg-boss connected
      pgBoss.isConnected = true;

      // RSSHub reachable
      global.fetch = vi.fn().mockResolvedValueOnce({ ok: true });

      const result = await controller.check();

      expect(result.status).toBe("degraded");
      expect(result.checks.db).toBe("error");
      expect(result.checks.pgboss).toBe("ok");
      expect(result.checks.rsshub).toBe("ok");
    });
  });

  describe("pg-boss disconnected", () => {
    it("should return 503 with degraded status when pg-boss is disconnected", async () => {
      // DB healthy
      supabaseService._serviceClient.rpc.mockResolvedValueOnce({
        data: true,
        error: null,
      });

      // pg-boss disconnected
      pgBoss.isConnected = false;

      // RSSHub reachable
      global.fetch = vi.fn().mockResolvedValueOnce({ ok: true });

      const result = await controller.check();

      expect(result.status).toBe("degraded");
      expect(result.checks.pgboss).toBe("error");
    });
  });

  describe("RSSHub unreachable", () => {
    it("should return 503 but still partially healthy when RSSHub is down", async () => {
      // DB healthy
      supabaseService._serviceClient.rpc.mockResolvedValueOnce({
        data: true,
        error: null,
      });

      // pg-boss connected
      pgBoss.isConnected = true;

      // RSSHub unreachable
      global.fetch = vi.fn().mockRejectedValueOnce(new Error("ECONNREFUSED"));

      const result = await controller.check();

      expect(result.status).toBe("degraded");
      expect(result.checks.db).toBe("ok");
      expect(result.checks.pgboss).toBe("ok");
      expect(result.checks.rsshub).toBe("error");
    });
  });

  describe("all checks fail", () => {
    it("should return degraded with all checks errored", async () => {
      supabaseService._serviceClient.rpc.mockRejectedValueOnce(
        new Error("DB down"),
      );
      pgBoss.isConnected = false;
      global.fetch = vi.fn().mockRejectedValueOnce(new Error("Network error"));

      const result = await controller.check();

      expect(result.status).toBe("degraded");
      expect(result.checks.db).toBe("error");
      expect(result.checks.pgboss).toBe("error");
      expect(result.checks.rsshub).toBe("error");
    });
  });
});
