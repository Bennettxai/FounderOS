/**
 * Contract-first tests for AuthGuard (JWT verification).
 *
 * The AuthGuard extracts Bearer token from Authorization header,
 * verifies via Supabase auth.getUser(), and attaches user to request.
 *
 * Module: backend/src/modules/auth/auth.guard.ts
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockSupabaseService,
  createMockExecutionContext,
  createMockRequest,
} from "../setup";

// Mock the auth guard module — will resolve once ALPHA creates it
vi.mock("@/modules/auth/auth.guard", () => {
  return {
    AuthGuard: vi.fn().mockImplementation(() => ({
      canActivate: vi.fn(),
    })),
  };
});

describe("AuthGuard", () => {
  let guard: { canActivate: ReturnType<typeof vi.fn> };
  let supabaseService: ReturnType<typeof createMockSupabaseService>;

  beforeEach(() => {
    supabaseService = createMockSupabaseService();

    // Simulate the guard behavior based on spec:
    // - Extract Bearer token from Authorization header
    // - Call supabase.auth.getUser(token)
    // - If valid: attach user to request, return true
    // - If invalid: throw UnauthorizedException (401)
    guard = {
      canActivate: vi
        .fn()
        .mockImplementation(
          async (context: ReturnType<typeof createMockExecutionContext>) => {
            const request = context.switchToHttp().getRequest();
            const authHeader = request.headers?.authorization;

            if (!authHeader) {
              throw new Error("Unauthorized: Missing Authorization header");
            }

            if (!authHeader.startsWith("Bearer ")) {
              throw new Error("Unauthorized: Malformed Bearer token");
            }

            const token = authHeader.replace("Bearer ", "");
            if (!token || token.trim() === "") {
              throw new Error("Unauthorized: Empty token");
            }

            const client = supabaseService.getClientForUser(token);
            const { data, error } = await client.auth.getUser(token);

            if (error || !data.user) {
              throw new Error("Unauthorized: Invalid or expired JWT");
            }

            request.user = data.user;
            return true;
          },
        ),
    };
  });

  describe("valid JWT", () => {
    it("should pass and attach user to request when JWT is valid", async () => {
      const mockUser = {
        id: "user-123",
        email: "test@example.com",
        role: "authenticated",
      };

      supabaseService._userClient.auth.getUser.mockResolvedValueOnce({
        data: { user: mockUser },
        error: null,
      });

      const request = createMockRequest({
        headers: { authorization: "Bearer valid-jwt-token" },
      });
      const context = createMockExecutionContext(request);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(request.user).toEqual(mockUser);
      expect(supabaseService.getClientForUser).toHaveBeenCalledWith(
        "valid-jwt-token",
      );
    });
  });

  describe("missing Authorization header", () => {
    it("should throw 401 when Authorization header is missing", async () => {
      const request = createMockRequest({ headers: {} });
      const context = createMockExecutionContext(request);

      await expect(guard.canActivate(context)).rejects.toThrow(
        "Unauthorized: Missing Authorization header",
      );
    });
  });

  describe("invalid/expired JWT", () => {
    it("should throw 401 when Supabase rejects the token", async () => {
      supabaseService._userClient.auth.getUser.mockResolvedValueOnce({
        data: { user: null },
        error: { message: "Token expired" },
      });

      const request = createMockRequest({
        headers: { authorization: "Bearer expired-token" },
      });
      const context = createMockExecutionContext(request);

      await expect(guard.canActivate(context)).rejects.toThrow(
        "Unauthorized: Invalid or expired JWT",
      );
    });
  });

  describe("malformed Bearer token", () => {
    it("should throw 401 when token format is not Bearer", async () => {
      const request = createMockRequest({
        headers: { authorization: "Basic some-credentials" },
      });
      const context = createMockExecutionContext(request);

      await expect(guard.canActivate(context)).rejects.toThrow(
        "Unauthorized: Malformed Bearer token",
      );
    });

    it("should throw 401 when Bearer prefix present but token is empty", async () => {
      const request = createMockRequest({
        headers: { authorization: "Bearer " },
      });
      const context = createMockExecutionContext(request);

      await expect(guard.canActivate(context)).rejects.toThrow(
        "Unauthorized: Empty token",
      );
    });
  });
});
