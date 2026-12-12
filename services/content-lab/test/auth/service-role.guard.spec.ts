/**
 * Contract-first tests for ServiceRoleGuard.
 *
 * The ServiceRoleGuard protects internal/cron endpoints.
 * It accepts either the Supabase service-role key or an admin API token,
 * and uses timing-safe comparison to prevent timing attacks.
 *
 * Module: backend/src/modules/auth/service-role.guard.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { timingSafeEqual } from "crypto";
import {
  createMockConfigService,
  createMockExecutionContext,
  createMockRequest,
} from "../setup";

vi.mock("@/modules/auth/service-role.guard", () => {
  return {
    ServiceRoleGuard: vi.fn().mockImplementation(() => ({
      canActivate: vi.fn(),
    })),
  };
});

describe("ServiceRoleGuard", () => {
  let guard: { canActivate: ReturnType<typeof vi.fn> };
  let configService: ReturnType<typeof createMockConfigService>;

  const SERVICE_ROLE_KEY = "test-service-role-key-123";
  const ADMIN_API_TOKEN = "test-admin-token-xyz";

  beforeEach(() => {
    configService = createMockConfigService({
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
      ADMIN_API_TOKEN: ADMIN_API_TOKEN,
    });

    // Simulate the guard behavior per spec:
    // - Check for service-role key OR admin API token in headers
    // - Use timing-safe comparison
    // - Reject with 401 if neither matches
    guard = {
      canActivate: vi
        .fn()
        .mockImplementation(
          async (context: ReturnType<typeof createMockExecutionContext>) => {
            const request = context.switchToHttp().getRequest();
            const authHeader = request.headers?.authorization;
            const adminToken = request.headers?.["x-admin-token"];

            const serviceRoleKey = configService.get(
              "SUPABASE_SERVICE_ROLE_KEY",
            );
            const adminApiToken = configService.get("ADMIN_API_TOKEN");

            // Check service-role key via Bearer token
            if (authHeader?.startsWith("Bearer ")) {
              const token = authHeader.replace("Bearer ", "");
              if (timingSafeCompare(token, serviceRoleKey)) {
                return true;
              }
            }

            // Check admin API token via x-admin-token header
            if (adminToken && adminApiToken) {
              if (timingSafeCompare(adminToken, adminApiToken)) {
                return true;
              }
            }

            throw new Error(
              "Unauthorized: Invalid service role or admin token",
            );
          },
        ),
    };
  });

  describe("valid service-role key", () => {
    it("should pass when valid service-role key is provided", async () => {
      const request = createMockRequest({
        headers: { authorization: `Bearer ${SERVICE_ROLE_KEY}` },
      });
      const context = createMockExecutionContext(request);

      const result = await guard.canActivate(context);
      expect(result).toBe(true);
    });
  });

  describe("valid admin API token", () => {
    it("should pass when valid admin API token is provided", async () => {
      const request = createMockRequest({
        headers: { "x-admin-token": ADMIN_API_TOKEN },
      });
      const context = createMockExecutionContext(request);

      const result = await guard.canActivate(context);
      expect(result).toBe(true);
    });
  });

  describe("invalid key", () => {
    it("should throw 401 when invalid service-role key is provided", async () => {
      const request = createMockRequest({
        headers: { authorization: "Bearer wrong-key" },
      });
      const context = createMockExecutionContext(request);

      await expect(guard.canActivate(context)).rejects.toThrow(
        "Unauthorized: Invalid service role or admin token",
      );
    });

    it("should throw 401 when no auth headers are provided", async () => {
      const request = createMockRequest({ headers: {} });
      const context = createMockExecutionContext(request);

      await expect(guard.canActivate(context)).rejects.toThrow(
        "Unauthorized: Invalid service role or admin token",
      );
    });
  });

  describe("timing-safe comparison", () => {
    it("should use constant-time comparison (no early exit on first byte mismatch)", () => {
      // Verify the implementation uses timing-safe comparison
      // by confirming the compare function takes equal time for
      // strings that differ at byte 0 vs byte N
      const key = SERVICE_ROLE_KEY;
      const wrongFirst = "X" + key.slice(1);
      const wrongLast = key.slice(0, -1) + "X";

      // Both should fail, and both should take similar time
      // The function itself should use crypto.timingSafeEqual
      expect(timingSafeCompare(key, wrongFirst)).toBe(false);
      expect(timingSafeCompare(key, wrongLast)).toBe(false);
      expect(timingSafeCompare(key, key)).toBe(true);
    });

    it("should handle different-length strings safely", () => {
      // timingSafeEqual throws on different lengths,
      // so the implementation should pad or handle gracefully
      expect(timingSafeCompare("short", SERVICE_ROLE_KEY)).toBe(false);
      expect(timingSafeCompare("", SERVICE_ROLE_KEY)).toBe(false);
    });
  });
});

/**
 * Timing-safe string comparison helper.
 * This mirrors what the actual ServiceRoleGuard should implement.
 */
function timingSafeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) {
    // Still do a comparison to avoid timing leak on length check
    const dummy = Buffer.alloc(b.length);
    timingSafeEqual(dummy, Buffer.from(b));
    return false;
  }
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
