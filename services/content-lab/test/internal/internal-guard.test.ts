import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { headers, internalApp, KEY } from "./app";

const WS = "11111111-1111-4111-8111-111111111111";
const FOS = "22222222-2222-4222-8222-222222222222";

describe("internal guards (M03-S04, W8)", () => {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    // A stub WorkspaceTx: the acting workspace WS maps to FOS, nothing else exists.
    const tx = {
      run: async (ws: string, fn: (c: { query: (sql: string, args: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }> }) => Promise<unknown>) =>
        fn({ query: async (sql: string) => (sql.includes("founderos_workspace_id") ? { rows: ws === WS ? [{ fos: FOS }] : [], rowCount: ws === WS ? 1 : 0 } : { rows: [], rowCount: 0 }) }),
      system: async () => ({}),
      ping: async () => true,
    };
    app = await internalApp({ tx: tx as never });
  });
  afterAll(async () => app?.close());

  const get = (h: Record<string, string>) => app.inject({ method: "GET", url: "/internal/v1/sources", headers: h });

  it("no key, a short key and a wrong key give 401 in the platform shape", async () => {
    for (const h of [{}, headers(WS, FOS, "short"), headers(WS, FOS, "w".repeat(40))]) {
      const r = await get(h as Record<string, string>);
      expect(r.statusCode).toBe(401);
      expect(r.json().error.code).toBe("unauthorized");
      expect(r.json().error.ref).toBeTruthy();
    }
  });
  it("an unknown workspace is 404", async () => {
    expect((await get(headers("33333333-3333-4333-8333-333333333333", FOS))).statusCode).toBe(404);
  });
  it("a FounderOS id that doesn't match the acting workspace is 404", async () => {
    expect((await get(headers(WS, "44444444-4444-4444-8444-444444444444"))).statusCode).toBe(404);
  });
  it("missing acting headers are 404, not a leak", async () => {
    expect((await get(headers())).statusCode).toBe(404);
  });
  it("the right key and mapping pass the guards", async () => {
    const r = await get(headers(WS, FOS));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ items: [], next_cursor: null });
    expect(KEY.length).toBeGreaterThanOrEqual(32);
  });
  it("internal routes live outside the api/v1 prefix", async () => {
    expect((await app.inject({ method: "GET", url: "/api/v1/internal/v1/sources", headers: headers(WS, FOS) })).statusCode).toBe(404);
  });
});
